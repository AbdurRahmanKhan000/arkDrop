//! arkDrop desktop core.
//!
//! Version 0.1.0 ships the full interface with clearly labelled demo
//! accounts. The provider, OAuth PKCE, and upload-queue foundations below
//! are real and unit tested; live sign-in switches on once the app is
//! registered with Google and Microsoft and the public client IDs are
//! entered in Settings. No credentials live in this codebase.

pub mod core;
pub mod oauth;
pub mod providers;

use serde::Serialize;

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
        demo_mode: true,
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
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            app_info,
            check_destination,
            provider_details
        ])
        .run(tauri::generate_context!())
        .expect("error while running arkDrop");
}
