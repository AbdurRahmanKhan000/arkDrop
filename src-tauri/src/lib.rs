//! arkDrop desktop core.
//!
//! Version 0.5.0 connects real Google Drive accounts: OAuth sign-in in
//! the browser, refresh tokens in Windows Credential Manager, resumable
//! chunked uploads, plus Google Picker to add existing folders.
//!
//! The Google desktop client secret is embedded at compile time in
//! production builds (injected by CI from a repository secret) so users
//! can simply install and sign in. Developer builds embed nothing and
//! fall back to a secret saved in Windows Credential Manager. The
//! secret is never committed to source, logged, or shown in the UI.

pub mod core;
pub mod credentials;
pub mod google;
pub mod oauth;
pub mod providers;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager, State};

use google::{AccountMeta, AccountView, DriveFolder, UploadControl};

// --------------------------------------------------------------- state

struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

struct UploadJob {
    account_id: String,
    folder_id: String,
    path: PathBuf,
    file_name: String,
    session: Option<String>,
    control: Arc<AtomicU8>, // 0 run, 1 pause, 2 cancel
    running: bool,
}

#[derive(Default)]
struct AppState {
    tokens: Mutex<HashMap<String, CachedToken>>,
    jobs: Mutex<HashMap<String, UploadJob>>,
    connect_cancel: Mutex<Option<Arc<AtomicBool>>>,
    job_counter: Mutex<u64>,
    active_uploads: Mutex<usize>,
    /// Paths handed over by Explorer right-click on first launch,
    /// waiting for the interface to pick them up.
    pending_paths: Mutex<Vec<String>>,
}

// ------------------------------------------------------------ settings

fn config_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("settings.json"))
}

/// The public Google client ID (not a secret). Stored in a plain
/// settings file so it can be edited; defaults to arkDrop's own ID.
fn load_client_id(app: &tauri::AppHandle) -> String {
    if let Some(path) = config_path(app) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(id) = value["google_client_id"].as_str() {
                    if !id.trim().is_empty() {
                        return id.trim().to_string();
                    }
                }
            }
        }
    }
    google::DEFAULT_CLIENT_ID.to_string()
}

fn load_settings(app: &tauri::AppHandle) -> serde_json::Value {
    config_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn save_settings(app: &tauri::AppHandle, value: &serde_json::Value) -> Result<(), String> {
    let path = config_path(app).ok_or("Could not find the settings folder.")?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|_| "Could not create the settings folder.".to_string())?;
    }
    std::fs::write(&path, value.to_string()).map_err(|_| "Could not save settings.".to_string())
}

fn save_client_id(app: &tauri::AppHandle, client_id: &str) -> Result<(), String> {
    let mut settings = load_settings(app);
    settings["google_client_id"] = serde_json::json!(client_id);
    save_settings(app, &settings)
}

/// Existing folders the user added through Google Picker, per account.
/// Only folder IDs and names live in the settings file — no tokens.
fn load_granted_folders(app: &tauri::AppHandle, account_id: &str) -> Vec<DriveFolder> {
    let settings = load_settings(app);
    settings["granted_folders"][account_id]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| serde_json::from_value::<DriveFolder>(item.clone()).ok())
                .map(|mut folder| {
                    folder.source = "existing".into();
                    folder
                })
                .collect()
        })
        .unwrap_or_default()
}

fn save_granted_folders(
    app: &tauri::AppHandle,
    account_id: &str,
    folders: &[DriveFolder],
) -> Result<(), String> {
    let mut settings = load_settings(app);
    if !settings["granted_folders"].is_object() {
        settings["granted_folders"] = serde_json::json!({});
    }
    settings["granted_folders"][account_id] = serde_json::to_value(folders)
        .map_err(|_| "Could not save the folder list.".to_string())?;
    save_settings(app, &settings)
}

/// Google desktop client secret embedded at compile time. Production
/// builds set ARKDROP_GOOGLE_CLIENT_SECRET in CI (from a GitHub Actions
/// secret entered by the owner); developer builds leave it unset.
/// Desktop-app secrets cannot truly stay hidden inside a shipped binary
/// — PKCE is the real protection — but the value must still never be
/// committed, logged, printed, or returned to the interface.
const EMBEDDED_GOOGLE_CLIENT_SECRET: Option<&str> =
    option_env!("ARKDROP_GOOGLE_CLIENT_SECRET");

fn google_secret_embedded() -> bool {
    EMBEDDED_GOOGLE_CLIENT_SECRET
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
}

fn client_secret() -> Result<String, String> {
    core::resolve_client_secret(
        EMBEDDED_GOOGLE_CLIENT_SECRET,
        credentials::get(credentials::GOOGLE_SECRET_KEY),
    )
    .ok_or_else(|| {
        "Add the Google app secret in Settings first — paste it once, or \
         import the JSON file you downloaded from Google."
            .to_string()
    })
}

// ------------------------------------------------------------- accounts

fn load_accounts() -> Vec<AccountMeta> {
    credentials::get(credentials::ACCOUNTS_INDEX_KEY)
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_accounts(accounts: &[AccountMeta]) -> Result<(), String> {
    let text = serde_json::to_string(accounts).unwrap_or_else(|_| "[]".into());
    credentials::set(credentials::ACCOUNTS_INDEX_KEY, &text)
}

/// A valid access token for an account, refreshing when needed.
/// Access tokens live in memory only.
fn access_token(
    app: &tauri::AppHandle,
    state: &AppState,
    account_id: &str,
) -> Result<String, String> {
    {
        let tokens = state.tokens.lock().unwrap();
        if let Some(cached) = tokens.get(account_id) {
            if cached.expires_at > Instant::now() + Duration::from_secs(60) {
                return Ok(cached.access_token.clone());
            }
        }
    }
    let refresh = credentials::get(&credentials::refresh_token_key(account_id))
        .ok_or_else(|| "This account is not connected. Please connect it again.".to_string())?;
    let client = google::http_client()?;
    let tokens =
        google::refresh_access_token(&client, &load_client_id(app), &client_secret()?, &refresh)?;
    if let Some(new_refresh) = &tokens.refresh_token {
        let _ = credentials::set(&credentials::refresh_token_key(account_id), new_refresh);
    }
    let ttl = tokens.expires_in.unwrap_or(3600).max(60);
    state.tokens.lock().unwrap().insert(
        account_id.to_string(),
        CachedToken {
            access_token: tokens.access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(ttl),
        },
    );
    Ok(tokens.access_token)
}

/// Run a Drive call; on an expired-token error, refresh once and retry.
fn with_token<T>(
    app: &tauri::AppHandle,
    state: &AppState,
    account_id: &str,
    call: impl Fn(&reqwest::blocking::Client, &str) -> Result<T, String>,
) -> Result<T, String> {
    let client = google::http_client()?;
    let token = access_token(app, state, account_id)?;
    match call(&client, &token) {
        Err(message) if message.contains("reconnect") => {
            state.tokens.lock().unwrap().remove(account_id);
            let token = access_token(app, state, account_id)?;
            call(&client, &token)
        }
        other => other,
    }
}

// -------------------------------------------------------------- commands

#[derive(Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    demo_mode: bool,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "arkDrop",
        version: env!("CARGO_PKG_VERSION"),
        demo_mode: false,
    }
}

/// Open one of arkDrop's own public links in the system browser.
/// Allow-listed so the UI can never open arbitrary addresses.
#[tauri::command]
fn open_external_link(url: String) -> Result<(), String> {
    const ALLOWED: [&str; 5] = [
        "https://github.com/AbdurRahmanKhan000",
        "https://www.linkedin.com/in/abdur-rahman-khan-a51ba33ab/",
        "https://portfolio-arkmfk.vercel.app/",
        "https://abdurrahmankhan000.github.io/arkDrop/",
        "mailto:arkmfk27@gmail.com",
    ];
    if !ALLOWED.contains(&url.as_str()) {
        return Err("That link could not be opened.".into());
    }
    open::that(&url).map_err(|_| "That link could not be opened.".to_string())
}

#[derive(Serialize)]
struct SettingsView {
    google_client_id: String,
    google_secret_saved: bool,
    /// True in production builds: sign-in is ready, no secret setup UI.
    google_secret_embedded: bool,
}

#[tauri::command]
fn get_settings(app: tauri::AppHandle) -> SettingsView {
    SettingsView {
        google_client_id: load_client_id(&app),
        google_secret_saved: credentials::get(credentials::GOOGLE_SECRET_KEY).is_some(),
        google_secret_embedded: google_secret_embedded(),
    }
}

#[tauri::command]
fn save_google_client_id(app: tauri::AppHandle, client_id: String) -> Result<(), String> {
    let trimmed = client_id.trim();
    if trimmed.is_empty() {
        return Err("The Google app ID cannot be empty.".into());
    }
    save_client_id(&app, trimmed)
}

#[tauri::command]
fn save_google_secret(secret: String) -> Result<(), String> {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return Err("Paste the Google app secret first.".into());
    }
    credentials::set(credentials::GOOGLE_SECRET_KEY, trimmed)
}

#[tauri::command]
fn clear_google_secret() {
    credentials::delete(credentials::GOOGLE_SECRET_KEY);
}

/// Import the JSON downloaded from Google Cloud. The secret goes
/// straight into Credential Manager and is never returned to the UI.
#[tauri::command]
fn import_google_json(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let text =
        std::fs::read_to_string(&path).map_err(|_| "Could not read that file.".to_string())?;
    let (client_id, secret) = google::parse_client_json(&text)?;
    credentials::set(credentials::GOOGLE_SECRET_KEY, &secret)?;
    save_client_id(&app, &client_id)?;
    Ok(client_id)
}

#[tauri::command]
async fn connect_google_account(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AccountView, String> {
    let client_id = load_client_id(&app);
    let secret = client_secret()?;
    let cancel = Arc::new(AtomicBool::new(false));
    *state.connect_cancel.lock().unwrap() = Some(cancel.clone());

    let cancel_for_task = cancel.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        google::connect_account(&client_id, &secret, &cancel_for_task)
    })
    .await
    .map_err(|_| "Sign-in stopped unexpectedly. Please try again.".to_string())?;
    *state.connect_cancel.lock().unwrap() = None;
    let (meta, tokens) = result?;

    let refresh = tokens
        .refresh_token
        .clone()
        .ok_or("Google did not provide long-term access. Please try again.")?;
    credentials::set(&credentials::refresh_token_key(&meta.id), &refresh)?;
    let mut accounts = load_accounts();
    accounts.retain(|a| a.id != meta.id);
    accounts.push(meta.clone());
    save_accounts(&accounts)?;

    let ttl = tokens.expires_in.unwrap_or(3600).max(60);
    state.tokens.lock().unwrap().insert(
        meta.id.clone(),
        CachedToken {
            access_token: tokens.access_token,
            expires_at: Instant::now() + Duration::from_secs(ttl),
        },
    );
    account_view(&app, &state, &meta)
}

#[tauri::command]
fn cancel_connect(state: State<'_, AppState>) {
    if let Some(cancel) = state.connect_cancel.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
}

fn account_view(
    app: &tauri::AppHandle,
    state: &AppState,
    meta: &AccountMeta,
) -> Result<AccountView, String> {
    match with_token(app, state, &meta.id, |client, token| {
        google::fetch_quota(client, token)
    }) {
        Ok((used, total)) => Ok(AccountView {
            id: meta.id.clone(),
            name: meta.name.clone(),
            email: meta.email.clone(),
            used_bytes: used,
            total_bytes: total,
            needs_reconnect: false,
        }),
        Err(_) => Ok(AccountView {
            id: meta.id.clone(),
            name: meta.name.clone(),
            email: meta.email.clone(),
            used_bytes: 0,
            total_bytes: 0,
            needs_reconnect: true,
        }),
    }
}

#[tauri::command]
async fn list_accounts(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<AccountView>, String> {
    let metas = load_accounts();
    let mut views = Vec::new();
    for meta in &metas {
        views.push(account_view(&app, &state, meta)?);
    }
    Ok(views)
}

#[tauri::command]
async fn disconnect_account(app: tauri::AppHandle, state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    if let Some(refresh) = credentials::get(&credentials::refresh_token_key(&account_id)) {
        if let Ok(client) = google::http_client() {
            google::revoke_token(&client, &refresh);
        }
    }
    credentials::delete(&credentials::refresh_token_key(&account_id));
    state.tokens.lock().unwrap().remove(&account_id);
    let _ = save_granted_folders(&app, &account_id, &[]);
    let mut accounts = load_accounts();
    accounts.retain(|a| a.id != account_id);
    save_accounts(&accounts)
}

#[tauri::command]
async fn list_folders(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<DriveFolder>, String> {
    let app_folders = with_token(&app, &state, &account_id, |client, token| {
        google::list_folders(client, token)
    })?;
    let granted = load_granted_folders(&app, &account_id);
    Ok(google::merge_folders(vec![app_folders, granted]))
}

/// Open Google Picker so the user can add existing folders from this
/// account. Granted folders persist per account in the settings file.
#[tauri::command]
async fn pick_existing_folders(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<DriveFolder>, String> {
    let account = load_accounts()
        .into_iter()
        .find(|a| a.id == account_id)
        .ok_or("This account is not connected. Please connect it again.")?;
    let client_id = load_client_id(&app);
    let secret = client_secret()?;
    let cancel = Arc::new(AtomicBool::new(false));
    *state.connect_cancel.lock().unwrap() = Some(cancel.clone());
    let cancel_for_task = cancel.clone();
    let email = account.email.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        google::pick_existing_folders(&client_id, &secret, &email, &cancel_for_task)
    })
    .await
    .map_err(|_| "Adding a folder stopped unexpectedly. Please try again.".to_string())?;
    *state.connect_cancel.lock().unwrap() = None;
    let picked = result?;
    let existing = load_granted_folders(&app, &account_id);
    let merged = google::merge_folders(vec![existing, picked.clone()]);
    save_granted_folders(&app, &account_id, &merged)?;
    Ok(picked)
}

/// Forget a Picker-added folder locally. The folder itself stays in
/// Google Drive untouched.
#[tauri::command]
fn remove_granted_folder(
    app: tauri::AppHandle,
    account_id: String,
    folder_id: String,
) -> Result<(), String> {
    let remaining: Vec<DriveFolder> = load_granted_folders(&app, &account_id)
        .into_iter()
        .filter(|f| f.id != folder_id)
        .collect();
    save_granted_folders(&app, &account_id, &remaining)
}

#[tauri::command]
async fn list_folder_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
) -> Result<Vec<String>, String> {
    with_token(&app, &state, &account_id, |client, token| {
        google::list_folder_file_names(client, token, &folder_id)
    })
}

#[tauri::command]
async fn create_folder(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    name: String,
) -> Result<DriveFolder, String> {
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() {
        return Err("Give the folder a name first.".into());
    }
    with_token(&app, &state, &account_id, |client, token| {
        google::create_folder(client, token, &trimmed)
    })
}

#[derive(Serialize)]
struct FileInfo {
    path: String,
    name: String,
    size: u64,
}

/// Collect files under a path. A folder (from Explorer right-click or
/// drag-and-drop) expands recursively to the files inside it; symlinked
/// folders are not followed, so loops cannot hang the app.
fn collect_files(path: &Path, out: &mut Vec<FileInfo>, depth: usize) {
    if out.len() >= 2000 || depth > 32 {
        return;
    }
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    if meta.is_file() {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        out.push(FileInfo {
            path: path.to_string_lossy().into_owned(),
            name,
            size: meta.len(),
        });
        return;
    }
    if meta.is_dir() {
        if let Ok(entries) = std::fs::read_dir(path) {
            let mut children: Vec<PathBuf> =
                entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
            children.sort();
            for child in children {
                let is_symlink = std::fs::symlink_metadata(&child)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false);
                if is_symlink && child.is_dir() {
                    continue;
                }
                collect_files(&child, out, depth + 1);
            }
        }
    }
}

#[tauri::command]
fn stat_files(paths: Vec<String>) -> Vec<FileInfo> {
    let mut out = Vec::new();
    for path in &paths {
        collect_files(Path::new(path), &mut out, 0);
    }
    out
}

/// Paths Explorer handed to this first launch, drained once the
/// interface is ready to show them on the Send screen.
#[tauri::command]
fn take_pending_paths(state: State<'_, AppState>) -> Vec<String> {
    std::mem::take(&mut *state.pending_paths.lock().unwrap())
}

// --------------------------------------------------------------- uploads

#[derive(Clone, Serialize)]
struct UploadEvent {
    id: String,
    status: String, // sending | paused | done | failed | cancelled
    sent_bytes: u64,
    total_bytes: u64,
    error: Option<String>,
}

fn emit(app: &tauri::AppHandle, event: UploadEvent) {
    let _ = app.emit("upload-progress", event);
}

#[tauri::command]
fn start_uploads(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    folder_id: String,
    paths: Vec<String>,
) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    for path in paths {
        let file_name = Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or("One of those files could not be read.")?;
        let id = {
            let mut counter = state.job_counter.lock().unwrap();
            *counter += 1;
            format!("upload-{}-{}", std::process::id(), *counter)
        };
        state.jobs.lock().unwrap().insert(
            id.clone(),
            UploadJob {
                account_id: account_id.clone(),
                folder_id: folder_id.clone(),
                path: PathBuf::from(path),
                file_name,
                session: None,
                control: Arc::new(AtomicU8::new(0)),
                running: false,
            },
        );
        ids.push(id.clone());
        spawn_upload(app.clone(), id);
    }
    Ok(ids)
}

fn spawn_upload(app: tauri::AppHandle, id: String) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let (account_id, folder_id, path, file_name, control, mut session) = {
            let mut jobs = state.jobs.lock().unwrap();
            match jobs.get_mut(&id) {
                Some(job) if !job.running => {
                    job.running = true;
                    job.control.store(0, Ordering::SeqCst);
                    (
                        job.account_id.clone(),
                        job.folder_id.clone(),
                        job.path.clone(),
                        job.file_name.clone(),
                        job.control.clone(),
                        job.session.clone(),
                    )
                }
                _ => return,
            }
        };
        // At most MAX_PARALLEL_UPLOADS uploads at once; the rest wait.
        loop {
            if control.load(Ordering::SeqCst) == 2 {
                let mut jobs = state.jobs.lock().unwrap();
                if let Some(job) = jobs.get_mut(&id) {
                    job.running = false;
                }
                let total = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                emit(&app, UploadEvent { id: id.clone(), status: "cancelled".into(), sent_bytes: 0, total_bytes: total, error: None });
                return;
            }
            {
                let mut active = state.active_uploads.lock().unwrap();
                if *active < crate::core::MAX_PARALLEL_UPLOADS {
                    *active += 1;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        let total = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        emit(
            &app,
            UploadEvent {
                id: id.clone(),
                status: "sending".into(),
                sent_bytes: 0,
                total_bytes: total,
                error: None,
            },
        );

        let control_fn = || match control.load(Ordering::SeqCst) {
            1 => UploadControl::Pause,
            2 => UploadControl::Cancel,
            _ => UploadControl::Run,
        };
        let app_for_progress = app.clone();
        let id_for_progress = id.clone();
        let progress = move |sent: u64, total: u64| {
            emit(
                &app_for_progress,
                UploadEvent {
                    id: id_for_progress.clone(),
                    status: "sending".into(),
                    sent_bytes: sent,
                    total_bytes: total,
                    error: None,
                },
            );
        };

        let run =
            |token: &str, session: &mut Option<String>| -> Result<google::UploadOutcome, String> {
                let client = google::http_client()?;
                google::upload_file(
                    &client,
                    token,
                    &path,
                    &file_name,
                    &folder_id,
                    session,
                    &control_fn,
                    &progress,
                )
            };

        let result = match access_token(&app, &state, &account_id) {
            Ok(token) => match run(&token, &mut session) {
                Err(message) if message.contains("reconnect") => {
                    // Refresh once, then resume the same session.
                    state.tokens.lock().unwrap().remove(&account_id);
                    match access_token(&app, &state, &account_id) {
                        Ok(token) => run(&token, &mut session),
                        Err(e) => Err(e),
                    }
                }
                other => other,
            },
            Err(e) => Err(e),
        };

        {
            let mut jobs = state.jobs.lock().unwrap();
            if let Some(job) = jobs.get_mut(&id) {
                job.running = false;
                job.session = session;
            }
        }
        {
            let mut active = state.active_uploads.lock().unwrap();
            *active = active.saturating_sub(1);
        }
        match result {
            Ok(_) => emit(
                &app,
                UploadEvent {
                    id,
                    status: "done".into(),
                    sent_bytes: total,
                    total_bytes: total,
                    error: None,
                },
            ),
            Err(message) if message == "cancelled" => emit(
                &app,
                UploadEvent {
                    id,
                    status: "cancelled".into(),
                    sent_bytes: 0,
                    total_bytes: total,
                    error: None,
                },
            ),
            Err(message) => emit(
                &app,
                UploadEvent {
                    id,
                    status: "failed".into(),
                    sent_bytes: 0,
                    total_bytes: total,
                    error: Some(message),
                },
            ),
        }
    });
}

#[tauri::command]
fn upload_control(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    action: String,
) -> Result<(), String> {
    match action.as_str() {
        "pause" | "resume" | "cancel" => {
            let jobs = state.jobs.lock().unwrap();
            let job = jobs.get(&id).ok_or("That upload is no longer active.")?;
            job.control.store(
                match action.as_str() {
                    "pause" => 1,
                    "cancel" => 2,
                    _ => 0,
                },
                Ordering::SeqCst,
            );
            Ok(())
        }
        "retry" => {
            spawn_upload(app, id);
            Ok(())
        }
        _ => Err("Unknown upload action.".into()),
    }
}

#[tauri::command]
fn check_destination(
    account_label: Option<String>,
    folder: String,
    total_file_bytes: u64,
    free_bytes: u64,
) -> core::DestinationCheck {
    core::validate_destination(
        account_label.as_deref(),
        &folder,
        total_file_bytes,
        free_bytes,
    )
}

#[tauri::command]
fn provider_details(provider: String) -> Result<providers::ProviderInfo, String> {
    match provider.as_str() {
        "google" => Ok(providers::provider_info(providers::Provider::Google)),
        "microsoft" => Ok(providers::provider_info(providers::Provider::Microsoft)),
        other => Err(format!("Unknown provider: {other}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_paths = core::extract_cli_paths(&std::env::args().collect::<Vec<_>>());
    tauri::Builder::default()
        // Explorer invokes the exe once per selected file. Single
        // instance forwards later paths to the running window instead
        // of opening a new copy each time. No background process: this
        // only exists while arkDrop itself is open.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let paths = core::extract_cli_paths(&argv);
            if !paths.is_empty() {
                let _ = app.emit("open-paths", paths);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState {
            pending_paths: Mutex::new(initial_paths),
            ..AppState::default()
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_settings,
            save_google_client_id,
            save_google_secret,
            clear_google_secret,
            import_google_json,
            connect_google_account,
            cancel_connect,
            list_accounts,
            disconnect_account,
            list_folders,
            pick_existing_folders,
            remove_granted_folder,
            list_folder_files,
            create_folder,
            stat_files,
            take_pending_paths,
            start_uploads,
            upload_control,
            check_destination,
            provider_details,
            open_external_link
        ])
        .run(tauri::generate_context!())
        .expect("error while running arkDrop");
}
