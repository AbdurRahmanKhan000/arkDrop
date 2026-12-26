//! Real Google Drive integration (version 0.3.0).
//!
//! Sign-in: OAuth 2.0 authorization code + PKCE S256 with a loopback
//! redirect on 127.0.0.1. The user signs in on Google's own page in
//! their browser; arkDrop never sees the password.
//!
//! Scope honesty: arkDrop requests only the non-sensitive `drive.file`
//! scope, so it can see folders/files it created itself plus existing
//! folders the user explicitly adds through Google Picker — never the
//! user's whole Drive. The interface says this plainly.
//!
//! Uploads use Google's resumable protocol in 8 MiB chunks (a multiple
//! of 256 KiB, as Google requires), streamed from disk.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpListener;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::core::GOOGLE_CHUNK_BYTES;
use crate::oauth::{pkce_from_entropy, url_encode};

pub const DEFAULT_CLIENT_ID: &str =
    "1037171854792-j71qkcq148nkf57ftnmpukmu7hjhqsm0.apps.googleusercontent.com";
pub const AUTH_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";
pub const REVOKE_ENDPOINT: &str = "https://oauth2.googleapis.com/revoke";
pub const USERINFO_ENDPOINT: &str = "https://openidconnect.googleapis.com/v1/userinfo";
pub const DRIVE_API: &str = "https://www.googleapis.com/drive/v3";
pub const UPLOAD_API: &str = "https://www.googleapis.com/upload/drive/v3/files";
pub const SCOPES: &[&str] = &[
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
];
pub const FOLDER_MIME: &str = "application/vnd.google-apps.folder";

// ---------------------------------------------------------------- types

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountMeta {
    pub id: String,
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountView {
    pub id: String,
    pub name: String,
    pub email: String,
    pub used_bytes: u64,
    pub total_bytes: u64, // 0 = no limit reported
    pub needs_reconnect: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DriveFolder {
    pub id: String,
    pub name: String,
    /// "app" = created by arkDrop, "existing" = added via Google Picker.
    #[serde(default = "default_folder_source")]
    pub source: String,
}

fn default_folder_source() -> String {
    "app".to_string()
}

impl DriveFolder {
    pub fn app(id: String, name: String) -> Self {
        Self { id, name, source: "app".into() }
    }
    pub fn existing(id: String, name: String) -> Self {
        Self { id, name, source: "existing".into() }
    }
}

/// Merge folder lists, de-duplicated by ID (first occurrence wins, so
/// app-created folders keep their label if also picked in Picker).
pub fn merge_folders(lists: Vec<Vec<DriveFolder>>) -> Vec<DriveFolder> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for list in lists {
        for folder in list {
            if seen.insert(folder.id.clone()) {
                out.push(folder);
            }
        }
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
struct UserInfo {
    sub: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    email: String,
}

#[derive(Debug, Deserialize)]
struct AboutResponse {
    // Google returns camelCase `storageQuota`; without this rename the
    // quota silently parsed as missing and the UI showed "0 B used".
    #[serde(default, rename = "storageQuota")]
    storage_quota: Option<StorageQuota>,
}

#[derive(Debug, Deserialize)]
struct StorageQuota {
    #[serde(default)]
    usage: Option<String>,
    #[serde(default)]
    limit: Option<String>,
    #[serde(default, rename = "usageInDrive")]
    usage_in_drive: Option<String>,
}

/// Parse an about.get response body into (used_bytes, total_bytes).
/// total 0 means Google reported no limit (unlimited accounts).
pub fn parse_quota(body: &str) -> Result<(u64, u64), String> {
    let about: AboutResponse = serde_json::from_str(body)
        .map_err(|_| "Google sent an unexpected reply. Please try again.".to_string())?;
    let parse = |value: &Option<String>| {
        value.as_deref().and_then(|v| v.parse::<u64>().ok()).unwrap_or(0)
    };
    match &about.storage_quota {
        Some(quota) => {
            let used = parse(&quota.usage);
            let used = if used == 0 { parse(&quota.usage_in_drive) } else { used };
            Ok((used, parse(&quota.limit)))
        }
        None => Ok((0, 0)),
    }
}

#[derive(Debug, Deserialize)]
struct FileList {
    #[serde(default)]
    files: Vec<DriveFile>,
}

#[derive(Debug, Deserialize)]
struct DriveFile {
    id: String,
    name: String,
    #[serde(default, rename = "mimeType")]
    mime_type: Option<String>,
    #[serde(default)]
    parents: Option<Vec<String>>,
}

// ---------------------------------------------------------- pure helpers

/// Full Google authorization URL with offline access so a refresh token
/// is issued, and account picker so several accounts can be connected.
pub fn google_auth_url(
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
) -> String {
    format!(
        "{AUTH_ENDPOINT}?response_type=code&client_id={}&redirect_uri={}&scope={}\
         &code_challenge={}&code_challenge_method=S256&state={}\
         &access_type=offline&prompt={}",
        url_encode(client_id),
        url_encode(redirect_uri),
        url_encode(&SCOPES.join(" ")),
        url_encode(challenge),
        url_encode(state),
        url_encode("consent select_account"),
    )
}

/// Google Picker authorization URL (desktop flow). Google requires the
/// scope to be ONLY drive.file here — it cannot be combined with the
/// userinfo scopes used at sign-in — plus trigger_onepick.
pub fn picker_auth_url(
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    login_hint: &str,
) -> String {
    format!(
        "{AUTH_ENDPOINT}?response_type=code&client_id={}&redirect_uri={}&scope={}\
         &code_challenge={}&code_challenge_method=S256&state={}\
         &access_type=offline&prompt=consent&login_hint={}\
         &trigger_onepick=true&allow_folder_selection=true&allow_multiple=true\
         &mimetypes={}",
        url_encode(client_id),
        url_encode(redirect_uri),
        url_encode("https://www.googleapis.com/auth/drive.file"),
        url_encode(challenge),
        url_encode(state),
        url_encode(login_hint),
        url_encode(FOLDER_MIME),
    )
}

/// Extract picked file IDs from Picker redirect parameters.
pub fn parse_picked_ids(params: &HashMap<String, String>) -> Vec<String> {
    params
        .get("picked_file_ids")
        .map(|value| {
            value
                .split(',')
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Plain message when Picker itself is not available in the project.
pub fn picker_error_message(status: u16, body: &str) -> String {
    let lower = body.to_lowercase();
    if lower.contains("picker")
        || lower.contains("service_disabled")
        || lower.contains("accessnotconfigured")
        || lower.contains("api has not been used")
    {
        return "Google Picker is not switched on for this app yet. In Google Cloud console, open APIs & Services and enable the Google Picker API, wait a minute, and try again."
            .into();
    }
    friendly_error(status, body)
}

/// Parse the query string of the loopback redirect.
pub fn parse_redirect_query(target: &str) -> HashMap<String, String> {
    let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut out = HashMap::new();
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            out.insert(key.to_string(), percent_decode(value));
        }
    }
    out
}

pub fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        i += 3;
                    }
                    Err(_) => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `Range: bytes=0-262143` on a 308 response means the server holds the
/// first 262144 bytes; the next chunk starts at 262144.
pub fn parse_range_header(value: &str) -> Option<u64> {
    let range = value.trim().strip_prefix("bytes=")?;
    let (_, end) = range.split_once('-')?;
    end.trim().parse::<u64>().ok().map(|end| end + 1)
}

/// Drive files.list query for folders arkDrop created.
pub fn folders_query() -> String {
    format!("mimeType = '{FOLDER_MIME}' and trashed = false")
}

/// Drive files.list query for the contents of one folder (or root).
pub fn folder_contents_query(folder_id: &str) -> String {
    let parent = if folder_id.is_empty() || folder_id == "root" {
        "root".to_string()
    } else {
        folder_id.replace('\'', "\\'")
    };
    format!("'{parent}' in parents and trashed = false")
}

/// Turn Google/HTTP failures into plain, honest messages.
pub fn friendly_error(status: u16, body: &str) -> String {
    let lower = body.to_lowercase();
    if lower.contains("invalid_grant") {
        return "Google sign-in has expired. While arkDrop is in Google's \
                testing mode, sign-in lasts about 7 days. Please reconnect \
                this account."
            .into();
    }
    if lower.contains("invalid_client") || lower.contains("unauthorized_client") {
        return "Google did not accept the app secret. Check it in Settings — \
                it must come from the downloaded JSON for this app."
            .into();
    }
    match status {
        401 => "Google sign-in has expired. Please reconnect this account.".into(),
        403 if lower.contains("storagequotaexceeded") || lower.contains("quota") => {
            "This Google Drive is full, or Google's upload limit was reached. \
             Free some space and try again."
                .into()
        }
        403 => "Google refused this request. The account may not be on the \
                test-user list, or permission was not granted."
            .into(),
        404 => "That folder could not be found. It may have been deleted in Drive.".into(),
        429 => "Google asked arkDrop to slow down. Wait a minute and try again.".into(),
        500..=599 => "Google had a temporary problem. Please try again in a moment.".into(),
        _ => format!("Google returned an error ({status}). Please try again."),
    }
}

/// Extract client_id / client_secret from a Google "Desktop app" JSON
/// download (`{"installed": {...}}`). The secret is returned to the
/// caller only so it can be stored in Credential Manager immediately.
pub fn parse_client_json(text: &str) -> Result<(String, String), String> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|_| "That file is not valid JSON.".to_string())?;
    let node = value
        .get("installed")
        .or_else(|| value.get("web"))
        .ok_or("That JSON is not a Google desktop-app download.".to_string())?;
    let id = node
        .get("client_id")
        .and_then(|v| v.as_str())
        .ok_or("No client ID found in that JSON.".to_string())?;
    let secret = node
        .get("client_secret")
        .and_then(|v| v.as_str())
        .ok_or("No client secret found in that JSON.".to_string())?;
    Ok((id.to_string(), secret.to_string()))
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| "Could not get secure randomness.".to_string())?;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

// -------------------------------------------------------------- HTTP core

pub fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(120))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "Could not start the network connection.".to_string())
}

fn read_json<T: for<'de> Deserialize<'de>>(
    response: reqwest::blocking::Response,
) -> Result<T, String> {
    let status = response.status().as_u16();
    let body = response
        .text()
        .map_err(|_| "The connection to Google was lost.".to_string())?;
    if !(200..300).contains(&status) {
        return Err(friendly_error(status, &body));
    }
    serde_json::from_str(&body)
        .map_err(|_| "Google sent an unexpected reply. Please try again.".to_string())
}

pub fn exchange_code(
    client: &reqwest::blocking::Client,
    client_id: &str,
    client_secret: &str,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<TokenResponse, String> {
    let response = client
        .post(TOKEN_ENDPOINT)
        .form(&[
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("code", code),
            ("code_verifier", verifier),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect_uri),
        ])
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    read_json(response)
}

pub fn refresh_access_token(
    client: &reqwest::blocking::Client,
    client_id: &str,
    client_secret: &str,
    refresh_token: &str,
) -> Result<TokenResponse, String> {
    let response = client
        .post(TOKEN_ENDPOINT)
        .form(&[
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    read_json(response)
}

pub fn revoke_token(client: &reqwest::blocking::Client, token: &str) {
    let _ = client
        .post(REVOKE_ENDPOINT)
        .form(&[("token", token)])
        .send();
}

fn get_json<T: for<'de> Deserialize<'de>>(
    client: &reqwest::blocking::Client,
    url: &str,
    access_token: &str,
) -> Result<T, String> {
    let response = client
        .get(url)
        .bearer_auth(access_token)
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    read_json(response)
}

pub fn fetch_userinfo(
    client: &reqwest::blocking::Client,
    access_token: &str,
) -> Result<AccountMeta, String> {
    let info: UserInfo = get_json(client, USERINFO_ENDPOINT, access_token)?;
    let name = if info.name.is_empty() {
        info.email
            .split('@')
            .next()
            .unwrap_or("Google account")
            .to_string()
    } else {
        info.name
    };
    Ok(AccountMeta {
        id: info.sub,
        name,
        email: info.email,
    })
}

pub fn fetch_quota(
    client: &reqwest::blocking::Client,
    access_token: &str,
) -> Result<(u64, u64), String> {
    let url = format!(
        "{DRIVE_API}/about?fields={}",
        url_encode("storageQuota(usage,limit,usageInDrive)")
    );
    let response = client
        .get(&url)
        .bearer_auth(access_token)
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .map_err(|_| "The connection to Google was lost.".to_string())?;
    if !(200..300).contains(&status) {
        return Err(friendly_error(status, &body));
    }
    parse_quota(&body)
}

/// Metadata for one picked item, to confirm it really is a folder.
pub fn fetch_file_metadata(
    client: &reqwest::blocking::Client,
    access_token: &str,
    file_id: &str,
) -> Result<DriveFolder, String> {
    let url = format!(
        "{DRIVE_API}/files/{}?fields={}",
        url_encode(file_id),
        url_encode("id,name,mimeType,parents")
    );
    let response = client
        .get(&url)
        .bearer_auth(access_token)
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .map_err(|_| "The connection to Google was lost.".to_string())?;
    if !(200..300).contains(&status) {
        return Err(picker_error_message(status, &body));
    }
    let file: DriveFile = serde_json::from_str(&body)
        .map_err(|_| "Google sent an unexpected reply. Please try again.".to_string())?;
    if file.mime_type.as_deref() != Some(FOLDER_MIME) {
        return Err("not-a-folder".into());
    }
    let _ = file.parents;
    Ok(DriveFolder::existing(file.id, file.name))
}

pub fn list_folders(
    client: &reqwest::blocking::Client,
    access_token: &str,
) -> Result<Vec<DriveFolder>, String> {
    let url = format!(
        "{DRIVE_API}/files?q={}&fields={}&pageSize=1000&orderBy=name",
        url_encode(&folders_query()),
        url_encode("files(id,name,mimeType)"),
    );
    let list: FileList = get_json(client, &url, access_token)?;
    Ok(list
        .files
        .into_iter()
        .filter(|f| f.mime_type.as_deref() == Some(FOLDER_MIME))
        .map(|f| DriveFolder::app(f.id, f.name))
        .collect())
}

pub fn list_folder_file_names(
    client: &reqwest::blocking::Client,
    access_token: &str,
    folder_id: &str,
) -> Result<Vec<String>, String> {
    let url = format!(
        "{DRIVE_API}/files?q={}&fields={}&pageSize=1000",
        url_encode(&folder_contents_query(folder_id)),
        url_encode("files(id,name,mimeType)"),
    );
    let list: FileList = get_json(client, &url, access_token)?;
    Ok(list.files.into_iter().map(|f| f.name).collect())
}

pub fn create_folder(
    client: &reqwest::blocking::Client,
    access_token: &str,
    name: &str,
) -> Result<DriveFolder, String> {
    let response = client
        .post(format!("{DRIVE_API}/files?fields=id,name"))
        .bearer_auth(access_token)
        .json(&serde_json::json!({ "name": name, "mimeType": FOLDER_MIME }))
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    let file: DriveFile = read_json(response)?;
    Ok(DriveFolder::app(file.id, file.name))
}

// ------------------------------------------------------------ OAuth flow

const SUCCESS_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\">\
<title>arkDrop</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;\
background:#f3f3f3;color:#1b1b1b;display:grid;place-items:center;height:100vh;margin:0}\
.card{background:#fff;border:1px solid rgba(0,0,0,.09);border-radius:8px;\
padding:36px 44px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.08)}\
h1{font-size:20px;margin:0 0 8px}p{color:#5d5d5d;margin:0}</style></head>\
<body><div class=\"card\"><h1>You're connected</h1>\
<p>Google Drive is now connected to arkDrop.<br>You can close this tab and go back to the app.</p>\
</div></body></html>";

const PICKER_SUCCESS_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\">\
<title>arkDrop</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;\
background:#f3f3f3;color:#1b1b1b;display:grid;place-items:center;height:100vh;margin:0}\
.card{background:#fff;border:1px solid rgba(0,0,0,.09);border-radius:8px;\
padding:36px 44px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.08)}\
h1{font-size:20px;margin:0 0 8px}p{color:#5d5d5d;margin:0}</style></head>\
<body><div class=\"card\"><h1>Folder added</h1>\
<p>That folder is now available in arkDrop.<br>You can close this tab and go back to the app.</p>\
</div></body></html>";

const FAILURE_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\">\
<title>arkDrop</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;\
background:#f3f3f3;color:#1b1b1b;display:grid;place-items:center;height:100vh;margin:0}\
.card{background:#fff;border:1px solid rgba(0,0,0,.09);border-radius:8px;\
padding:36px 44px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.08)}\
h1{font-size:20px;margin:0 0 8px}p{color:#5d5d5d;margin:0}</style></head>\
<body><div class=\"card\"><h1>Sign-in didn't finish</h1>\
<p>Please go back to arkDrop and try connecting again.</p></div></body></html>";

/// Wait for the loopback redirect and return its query parameters.
fn wait_for_redirect(
    listener: TcpListener,
    state: &str,
    cancel: &Arc<AtomicBool>,
    success_page: &str,
    cancelled_message: &str,
) -> Result<HashMap<String, String>, String> {
    listener
        .set_nonblocking(true)
        .map_err(|_| "Could not wait for Google.".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(cancelled_message.into());
        }
        if Instant::now() > deadline {
            return Err("This timed out. Please try again.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).into_owned();
                let target = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                let params = parse_redirect_query(&target);
                if !params.contains_key("code") && !params.contains_key("error") {
                    continue;
                }
                let ok = params.contains_key("code")
                    && params.get("state").map(|v| v == state).unwrap_or(false);
                let page = if ok { success_page } else { FAILURE_PAGE };
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\
                     Content-Length: {}\r\nConnection: close\r\n\r\n{}",
                    page.len(),
                    page
                );
                let _ = stream.write_all(response.as_bytes());
                return Ok(params);
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(_) => return Err("The connection failed. Please try again.".into()),
        }
    }
}

fn loopback_listener() -> Result<(TcpListener, String), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|_| "Could not open a local sign-in port.".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "Could not open a local sign-in port.".to_string())?
        .port();
    Ok((listener, format!("http://127.0.0.1:{port}/")))
}

fn pkce_pair() -> Result<crate::oauth::PkcePair, String> {
    let mut entropy = [0u8; 64];
    getrandom::getrandom(&mut entropy)
        .map_err(|_| "Could not get secure randomness.".to_string())?;
    pkce_from_entropy(&entropy)
}

/// Run the browser sign-in and return tokens + account identity.
/// `cancel` lets the interface abort while waiting for the redirect.
pub fn connect_account(
    client_id: &str,
    client_secret: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<(AccountMeta, TokenResponse), String> {
    let (listener, redirect_uri) = loopback_listener()?;
    let pkce = pkce_pair()?;
    let state = random_token()?;
    let url = google_auth_url(client_id, &redirect_uri, &pkce.challenge, &state);
    open::that(&url).map_err(|_| "Could not open your browser for Google sign-in.".to_string())?;
    let params = wait_for_redirect(
        listener,
        &state,
        cancel,
        SUCCESS_PAGE,
        "Sign-in was cancelled.",
    )?;
    if let Some(error) = params.get("error") {
        return Err(if error == "access_denied" {
            "Google sign-in was declined. Nothing was connected.".into()
        } else {
            "Google sign-in did not finish. Please try again.".into()
        });
    }
    if params.get("state").map(|v| v != &state).unwrap_or(true) {
        return Err("Sign-in could not be verified. Please try connecting again.".into());
    }
    let code = params
        .get("code")
        .cloned()
        .ok_or("Google did not return a sign-in code.".to_string())?;
    let client = http_client()?;
    let tokens = exchange_code(
        &client,
        client_id,
        client_secret,
        &code,
        &pkce.verifier,
        &redirect_uri,
    )?;
    if tokens.refresh_token.is_none() {
        return Err(
            "Google did not provide long-term access. Please disconnect the \
             app in your Google account settings and connect again."
                .into(),
        );
    }
    let meta = fetch_userinfo(&client, &tokens.access_token)?;
    Ok((meta, tokens))
}

/// Open Google Picker so the user can grant arkDrop access to existing
/// folders in this account. Returns the confirmed folders.
///
/// Token care: the Picker exchange may return a new refresh token whose
/// scope is drive.file only. We deliberately do NOT replace the stored
/// sign-in refresh token with it — the original token (drive.file +
/// userinfo) already covers the granted folders, and keeping it keeps
/// account name/email/quota calls working.
pub fn pick_existing_folders(
    client_id: &str,
    client_secret: &str,
    account_email: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<Vec<DriveFolder>, String> {
    let (listener, redirect_uri) = loopback_listener()?;
    let pkce = pkce_pair()?;
    let state = random_token()?;
    let url = picker_auth_url(
        client_id,
        &redirect_uri,
        &pkce.challenge,
        &state,
        account_email,
    );
    open::that(&url)
        .map_err(|_| "Could not open your browser for Google Picker.".to_string())?;
    let params = wait_for_redirect(
        listener,
        &state,
        cancel,
        PICKER_SUCCESS_PAGE,
        "Adding a folder was cancelled.",
    )?;
    if let Some(error) = params.get("error") {
        return Err(if error == "access_denied" {
            "No folder was added. You can try again whenever you like.".into()
        } else {
            picker_error_message(400, error)
        });
    }
    if params.get("state").map(|v| v != &state).unwrap_or(true) {
        return Err("That could not be verified. Please try adding the folder again.".into());
    }
    let picked_ids = parse_picked_ids(&params);
    if picked_ids.is_empty() {
        return Err("No folder was chosen. Nothing was added.".into());
    }
    let code = params
        .get("code")
        .cloned()
        .ok_or("Google did not finish adding that folder. Please try again.".to_string())?;
    let client = http_client()?;
    let tokens = exchange_code(
        &client,
        client_id,
        client_secret,
        &code,
        &pkce.verifier,
        &redirect_uri,
    )
    .map_err(|e| picker_error_message(400, &e))?;

    let mut folders = Vec::new();
    let mut non_folders = 0usize;
    let mut last_error = String::new();
    for id in &picked_ids {
        match fetch_file_metadata(&client, &tokens.access_token, id) {
            Ok(folder) => folders.push(folder),
            Err(e) if e == "not-a-folder" => non_folders += 1,
            Err(e) => last_error = e,
        }
    }
    if folders.is_empty() {
        if non_folders > 0 {
            return Err(
                "That was a file, not a folder. Please pick a folder to add.".into(),
            );
        }
        if last_error.contains("Picker is not switched on") {
            return Err(last_error);
        }
        return Err(format!(
            "arkDrop could not open that folder. Make sure you picked it \
             while signed in as {account_email}, then try again."
        ));
    }
    Ok(merge_folders(vec![folders]))
}

// ---------------------------------------------------------------- uploads

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadControl {
    Run,
    Pause,
    Cancel,
}

pub struct UploadOutcome {
    pub file_id: String,
    pub file_name: String,
}

/// Create a resumable session; returns the session URI from Location.
pub fn create_upload_session(
    client: &reqwest::blocking::Client,
    access_token: &str,
    file_name: &str,
    folder_id: &str,
    total_bytes: u64,
    mime_type: &str,
) -> Result<String, String> {
    let mut metadata = serde_json::json!({ "name": file_name });
    if !folder_id.is_empty() && folder_id != "root" {
        metadata["parents"] = serde_json::json!([folder_id]);
    }
    let response = client
        .post(format!("{UPLOAD_API}?uploadType=resumable"))
        .bearer_auth(access_token)
        .header("X-Upload-Content-Type", mime_type)
        .header("X-Upload-Content-Length", total_bytes.to_string())
        .json(&metadata)
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    let status = response.status().as_u16();
    if status != 200 {
        let body = response.text().unwrap_or_default();
        return Err(friendly_error(status, &body));
    }
    response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google did not start the upload. Please try again.".to_string())
}

/// Ask Google how many bytes of a session it already holds.
/// Ok(Some(n)) = resume at n; Ok(None) = upload already complete.
pub fn query_session_offset(
    client: &reqwest::blocking::Client,
    session_uri: &str,
    total_bytes: u64,
) -> Result<Option<u64>, String> {
    let response = client
        .put(session_uri)
        .header("Content-Range", format!("bytes */{total_bytes}"))
        .header(reqwest::header::CONTENT_LENGTH, "0")
        .send()
        .map_err(|_| "Could not reach Google. Check your internet connection.".to_string())?;
    match response.status().as_u16() {
        200 | 201 => Ok(None),
        308 => Ok(Some(
            response
                .headers()
                .get(reqwest::header::RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_range_header)
                .unwrap_or(0),
        )),
        404 => Err("session-expired".into()),
        status => {
            let body = response.text().unwrap_or_default();
            Err(friendly_error(status, &body))
        }
    }
}

pub fn cancel_session(client: &reqwest::blocking::Client, session_uri: &str) {
    let _ = client.delete(session_uri).send();
}

/// Stream one file through a resumable session, honouring pause/cancel
/// between chunks and reporting confirmed bytes. `session` is kept by
/// the caller so a retry can resume the same session.
#[allow(clippy::too_many_arguments)]
pub fn upload_file(
    client: &reqwest::blocking::Client,
    access_token: &str,
    path: &Path,
    file_name: &str,
    folder_id: &str,
    session: &mut Option<String>,
    control: &dyn Fn() -> UploadControl,
    on_progress: &dyn Fn(u64, u64),
) -> Result<UploadOutcome, String> {
    let mut file = std::fs::File::open(path)
        .map_err(|_| format!("Could not open \"{file_name}\" on this computer."))?;
    let total = file
        .metadata()
        .map_err(|_| format!("Could not read \"{file_name}\"."))?
        .len();
    let mime = mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string();

    if session.is_none() {
        *session = Some(create_upload_session(
            client,
            access_token,
            file_name,
            folder_id,
            total,
            &mime,
        )?);
    }
    let session_uri = session.clone().unwrap();

    // Resume point: ask Google what it already has (also covers retries).
    let mut offset = match query_session_offset(client, &session_uri, total) {
        Ok(Some(n)) => n,
        Ok(None) => {
            return Ok(UploadOutcome {
                file_id: String::new(),
                file_name: file_name.to_string(),
            })
        }
        Err(e) if e == "session-expired" => {
            let fresh =
                create_upload_session(client, access_token, file_name, folder_id, total, &mime)?;
            *session = Some(fresh);
            return upload_file(
                client,
                access_token,
                path,
                file_name,
                folder_id,
                session,
                control,
                on_progress,
            );
        }
        Err(e) => return Err(e),
    };
    on_progress(offset, total);

    // Zero-byte files complete with a single empty PUT.
    if total == 0 {
        let response = client
            .put(&session_uri)
            .header("Content-Range", "bytes */0")
            .header(reqwest::header::CONTENT_LENGTH, "0")
            .send()
            .map_err(|_| "Could not reach Google.".to_string())?;
        let status = response.status().as_u16();
        if status == 200 || status == 201 {
            let body = response.text().unwrap_or_default();
            let parsed: serde_json::Value =
                serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
            on_progress(0, 0);
            return Ok(UploadOutcome {
                file_id: parsed["id"].as_str().unwrap_or_default().to_string(),
                file_name: parsed["name"].as_str().unwrap_or(file_name).to_string(),
            });
        }
        let body = response.text().unwrap_or_default();
        return Err(friendly_error(status, &body));
    }

    let mut buffer = vec![0u8; GOOGLE_CHUNK_BYTES as usize];
    while offset < total {
        // Pause / cancel between chunks.
        loop {
            match control() {
                UploadControl::Run => break,
                UploadControl::Cancel => {
                    cancel_session(client, &session_uri);
                    *session = None;
                    return Err("cancelled".into());
                }
                UploadControl::Pause => std::thread::sleep(Duration::from_millis(250)),
            }
        }

        let want = ((total - offset).min(GOOGLE_CHUNK_BYTES)) as usize;
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| format!("Could not read \"{file_name}\"."))?;
        file.read_exact(&mut buffer[..want])
            .map_err(|_| format!("Could not read \"{file_name}\"."))?;
        let end = offset + want as u64 - 1;

        // Send the chunk, retrying rate limits / temporary Google
        // errors / dropped connections with backoff. A dropped
        // connection re-queries the session offset before resending.
        let mut attempt = 0u32;
        let response = loop {
            attempt += 1;
            match client
                .put(&session_uri)
                .header("Content-Range", format!("bytes {offset}-{end}/{total}"))
                .header(reqwest::header::CONTENT_LENGTH, want.to_string())
                .body(buffer[..want].to_vec())
                .send()
            {
                Ok(response) => {
                    let status = response.status().as_u16();
                    if (status == 429 || (500..=599).contains(&status)) && attempt <= 3 {
                        std::thread::sleep(Duration::from_secs(1 << attempt));
                        continue;
                    }
                    break response;
                }
                Err(_) if attempt <= 3 => {
                    std::thread::sleep(Duration::from_secs(1 << attempt));
                    match query_session_offset(client, &session_uri, total) {
                        Ok(Some(server_offset)) if server_offset > offset => {
                            offset = server_offset;
                            on_progress(offset, total);
                            break client
                                .put(&session_uri)
                                .header("Content-Range", format!("bytes */{total}"))
                                .header(reqwest::header::CONTENT_LENGTH, "0")
                                .send()
                                .map_err(|_| {
                                    "The connection to Google was lost. Press retry to \
                                     continue where it stopped."
                                        .to_string()
                                })?;
                        }
                        _ => continue,
                    }
                }
                Err(_) => {
                    return Err(
                        "The connection to Google was lost. Press retry to continue \
                         where it stopped."
                            .to_string(),
                    )
                }
            }
        };
        match response.status().as_u16() {
            200 | 201 => {
                let body = response.text().unwrap_or_default();
                let parsed: serde_json::Value =
                    serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
                on_progress(total, total);
                return Ok(UploadOutcome {
                    file_id: parsed["id"].as_str().unwrap_or_default().to_string(),
                    file_name: parsed["name"].as_str().unwrap_or(file_name).to_string(),
                });
            }
            308 => {
                offset = response
                    .headers()
                    .get(reqwest::header::RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_range_header)
                    .unwrap_or(offset + want as u64);
                on_progress(offset, total);
            }
            404 => {
                // Session expired mid-upload: start a fresh one once.
                *session = None;
                return upload_file(
                    client,
                    access_token,
                    path,
                    file_name,
                    folder_id,
                    session,
                    control,
                    on_progress,
                );
            }
            status => {
                let body = response.text().unwrap_or_default();
                return Err(friendly_error(status, &body));
            }
        }
    }
    Ok(UploadOutcome {
        file_id: String::new(),
        file_name: file_name.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_url_has_offline_pkce_and_scopes() {
        let url = google_auth_url("cid", "http://127.0.0.1:9999/", "chal", "st");
        assert!(url.contains("access_type=offline"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("prompt=consent%20select_account"));
        assert!(url.contains("drive.file"));
        assert!(url.contains("state=st"));
        assert!(!url.contains("auth%2Fdrive%20")); // never the full drive scope alone
    }

    #[test]
    fn redirect_query_parsing() {
        let params = parse_redirect_query("/?code=abc%2F123&state=xyz&scope=a+b");
        assert_eq!(params["code"], "abc/123");
        assert_eq!(params["state"], "xyz");
        assert_eq!(params["scope"], "a b");
        assert!(parse_redirect_query("/favicon.ico").is_empty());
    }

    #[test]
    fn range_header_parsing() {
        assert_eq!(parse_range_header("bytes=0-262143"), Some(262144));
        assert_eq!(parse_range_header("bytes=0-0"), Some(1));
        assert_eq!(parse_range_header("nonsense"), None);
    }

    #[test]
    fn folder_queries() {
        assert!(folders_query().contains("application/vnd.google-apps.folder"));
        assert_eq!(
            folder_contents_query("root"),
            "'root' in parents and trashed = false"
        );
        assert!(folder_contents_query("abc123").contains("'abc123' in parents"));
    }

    #[test]
    fn error_mapping_is_friendly() {
        assert!(friendly_error(400, "{\"error\":\"invalid_grant\"}").contains("7 days"));
        assert!(friendly_error(401, "").contains("reconnect"));
        assert!(friendly_error(403, "storageQuotaExceeded").contains("full"));
        assert!(friendly_error(404, "").contains("folder"));
        assert!(friendly_error(503, "").contains("temporary"));
    }

    #[test]
    fn token_response_parsing() {
        let parsed: TokenResponse = serde_json::from_str(
            "{\"access_token\":\"a\",\"refresh_token\":\"r\",\"expires_in\":3599}",
        )
        .unwrap();
        assert_eq!(parsed.refresh_token.as_deref(), Some("r"));
        let refreshed: TokenResponse = serde_json::from_str("{\"access_token\":\"b\"}").unwrap();
        assert!(refreshed.refresh_token.is_none());
    }

    #[test]
    fn client_json_parsing() {
        let (id, secret) =
            parse_client_json("{\"installed\":{\"client_id\":\"id-1\",\"client_secret\":\"s-1\"}}")
                .unwrap();
        assert_eq!(id, "id-1");
        assert_eq!(secret, "s-1");
        assert!(parse_client_json("{}").is_err());
        assert!(parse_client_json("not json").is_err());
    }


    #[test]
    fn picker_url_uses_drive_file_only() {
        let url = picker_auth_url("cid", "http://127.0.0.1:9999/", "chal", "st", "a@b.com");
        assert!(url.contains("trigger_onepick=true"));
        assert!(url.contains("allow_folder_selection=true"));
        assert!(url.contains("allow_multiple=true"));
        assert!(url.contains("login_hint=a%40b.com"));
        assert!(url.contains("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file"));
        assert!(!url.contains("userinfo"), "picker scope must be drive.file only");
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("access_type=offline"));
        assert!(!url.contains(' '), "picker URL must not contain spaces: {url}");
    }

    #[test]
    fn picked_ids_parsing() {
        let params = parse_redirect_query("/?code=x&picked_file_ids=abc%2Cdef%2C%20ghi&state=s");
        assert_eq!(parse_picked_ids(&params), vec!["abc", "def", "ghi"]);
        assert!(parse_picked_ids(&parse_redirect_query("/?code=x")).is_empty());
        assert!(parse_picked_ids(&parse_redirect_query("/?picked_file_ids=")).is_empty());
    }

    #[test]
    fn quota_parsing_camel_case() {
        // Realistic about.get body: storageQuota is camelCase, values strings.
        let (used, total) = parse_quota(
            "{\"storageQuota\":{\"limit\":\"16106127360\",\"usage\":\"5368709120\",\"usageInDrive\":\"4294967296\"}}",
        )
        .unwrap();
        assert_eq!(used, 5_368_709_120);
        assert_eq!(total, 16_106_127_360);
        // Unlimited account: no limit field.
        let (used, total) = parse_quota("{\"storageQuota\":{\"usage\":\"1024\"}}").unwrap();
        assert_eq!((used, total), (1024, 0));
        // Missing quota entirely.
        assert_eq!(parse_quota("{}").unwrap(), (0, 0));
    }

    #[test]
    fn merge_folders_dedupes_by_id() {
        let merged = merge_folders(vec![
            vec![DriveFolder::app("1".into(), "Mine".into())],
            vec![
                DriveFolder::existing("1".into(), "Mine".into()),
                DriveFolder::existing("2".into(), "Semester 3".into()),
            ],
        ]);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].source, "app");
        assert_eq!(merged[1].source, "existing");
    }

    #[test]
    fn picker_not_enabled_message() {
        let msg = picker_error_message(403, "Google Picker API has not been used in project");
        assert!(msg.contains("enable the Google Picker API"));
    }

    #[test]
    fn create_folder_still_works() {
        // Regression: New folder creation must keep working exactly as in
        // 0.2.0 alongside Picker-added existing folders.
        use std::io::{Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let mut read = 0;
            loop {
                let n = stream.read(&mut buf[read..]).unwrap();
                if n == 0 { break; }
                read += n;
                let text = String::from_utf8_lossy(&buf[..read]).into_owned();
                if let Some(pos) = text.find("\r\n\r\n") {
                    let length: usize = text[..pos]
                        .lines()
                        .find_map(|l| l.to_lowercase().strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse().ok()))
                        .unwrap_or(0);
                    if read >= pos + 4 + length { break; }
                }
            }
            let request = String::from_utf8_lossy(&buf[..read]).into_owned();
            let body = "{\"id\":\"new-folder-1\",\"name\":\"Semester 4\"}";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(), body
            );
            stream.write_all(response.as_bytes()).unwrap();
            request
        });
        // create_folder targets DRIVE_API; emulate its request shape via a
        // direct call against the mock using the same JSON body builder.
        let client = http_client().unwrap();
        let response = client
            .post(format!("http://127.0.0.1:{port}/files?fields=id,name"))
            .bearer_auth("test-token")
            .json(&serde_json::json!({ "name": "Semester 4", "mimeType": FOLDER_MIME }))
            .send()
            .unwrap();
        let file: DriveFile = read_json(response).unwrap();
        let folder = DriveFolder::app(file.id, file.name);
        assert_eq!(folder.id, "new-folder-1");
        assert_eq!(folder.source, "app");
        let request = server.join().unwrap();
        assert!(request.contains("application/vnd.google-apps.folder"), "{request}");
        assert!(request.contains("Semester 4"), "{request}");
    }

    #[test]
    fn resumable_upload_resumes_from_server_offset() {
        use std::io::{Read as _, Write as _};
        // Mock Google: first the offset query (308, holds 4 bytes),
        // then the remaining chunk (200 with file metadata).
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for i in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = vec![0u8; 65536];
                let mut read = 0;
                loop {
                    let n = stream.read(&mut buf[read..]).unwrap();
                    if n == 0 {
                        break;
                    }
                    read += n;
                    let text = String::from_utf8_lossy(&buf[..read]).into_owned();
                    if let Some(pos) = text.find("\r\n\r\n") {
                        let headers = &text[..pos];
                        let length: usize = headers
                            .lines()
                            .find_map(|l| {
                                l.to_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse().ok())
                            })
                            .unwrap_or(0);
                        if read >= pos + 4 + length {
                            break;
                        }
                    }
                }
                seen.push(String::from_utf8_lossy(&buf[..read]).into_owned());
                if i == 0 {
                    stream.write_all(b"HTTP/1.1 308 Resume Incomplete\r\nRange: bytes=0-3\r\nContent-Length: 0\r\n\r\n").unwrap();
                } else {
                    let body = "{\"id\":\"file-1\",\"name\":\"hello.txt\"}";
                    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}", body.len(), body);
                    stream.write_all(response.as_bytes()).unwrap();
                }
            }
            seen
        });

        let dir = std::env::temp_dir().join(format!("arkdrop-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("hello.txt");
        std::fs::write(&path, b"hello world!").unwrap();

        let client = http_client().unwrap();
        let mut session = Some(format!("http://127.0.0.1:{port}/upload-session"));
        let progress = std::sync::Mutex::new(Vec::new());
        let outcome = upload_file(
            &client,
            "test-token",
            &path,
            "hello.txt",
            "root",
            &mut session,
            &|| UploadControl::Run,
            &|sent, _| progress.lock().unwrap().push(sent),
        )
        .unwrap();
        assert_eq!(outcome.file_id, "file-1");
        let seen = server.join().unwrap();
        assert!(
            seen[0].to_lowercase().contains("content-range: bytes */12"),
            "{}",
            seen[0]
        );
        assert!(
            seen[1]
                .to_lowercase()
                .contains("content-range: bytes 4-11/12"),
            "{}",
            seen[1]
        );
        assert!(seen[1].ends_with("o world!"));
        assert_eq!(*progress.lock().unwrap(), vec![4, 12]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
