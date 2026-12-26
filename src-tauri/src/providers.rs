//! Cloud provider definitions: Google Drive and Microsoft OneDrive.
//!
//! arkDrop talks to the official APIs directly from the user's computer.
//! There is no arkDrop server. Sign-in uses OAuth 2.0 with PKCE and a
//! loopback redirect (see `oauth.rs`); tokens belong in Windows
//! Credential Manager, never in files or settings.

use serde::Serialize;

use crate::core::{GOOGLE_CHUNK_BYTES, MICROSOFT_CHUNK_BYTES};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    Microsoft,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderInfo {
    pub provider: Provider,
    /// Friendly name shown to people, e.g. "Google Drive".
    pub display_name: &'static str,
    pub authorization_endpoint: &'static str,
    pub token_endpoint: &'static str,
    pub api_base: &'static str,
    /// Least-privilege scopes for version 1 (send files).
    ///
    /// Google `drive.file` is non-sensitive: the app can create files and
    /// manage the ones it created. Organizing a whole existing drive in
    /// version 2 needs the restricted `drive` scope and Google
    /// verification, so it is deliberately not requested yet.
    pub scopes: &'static [&'static str],
    pub chunk_bytes: u64,
}

pub fn provider_info(provider: Provider) -> ProviderInfo {
    match provider {
        Provider::Google => ProviderInfo {
            provider,
            display_name: "Google Drive",
            authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
            token_endpoint: "https://oauth2.googleapis.com/token",
            api_base: "https://www.googleapis.com/drive/v3",
            scopes: &[
                "https://www.googleapis.com/auth/drive.file",
                "https://www.googleapis.com/auth/userinfo.email",
                "https://www.googleapis.com/auth/userinfo.profile",
            ],
            chunk_bytes: GOOGLE_CHUNK_BYTES,
        },
        Provider::Microsoft => ProviderInfo {
            provider,
            display_name: "OneDrive",
            authorization_endpoint:
                "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
            token_endpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
            api_base: "https://graph.microsoft.com/v1.0",
            scopes: &["openid", "profile", "offline_access", "Files.ReadWrite"],
            chunk_bytes: MICROSOFT_CHUNK_BYTES,
        },
    }
}

/// Where a resumable upload session is created for each provider.
/// `folder_id` is the destination folder; `file_name` the name on the drive.
pub fn upload_session_url(provider: Provider, folder_id: &str, file_name: &str) -> String {
    match provider {
        // POST with JSON metadata; the session URI comes back in Location.
        Provider::Google => {
            "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable".to_string()
        }
        Provider::Microsoft => format!(
            "https://graph.microsoft.com/v1.0/me/drive/items/{folder_id}:/{file_name}:/createUploadSession"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_uses_least_privilege_scope() {
        let info = provider_info(Provider::Google);
        assert!(info
            .scopes
            .contains(&"https://www.googleapis.com/auth/drive.file"));
        assert!(!info
            .scopes
            .contains(&"https://www.googleapis.com/auth/drive"));
    }

    #[test]
    fn microsoft_uses_files_readwrite() {
        let info = provider_info(Provider::Microsoft);
        assert!(info.scopes.contains(&"Files.ReadWrite"));
        assert!(info.scopes.contains(&"offline_access"));
    }

    #[test]
    fn upload_session_urls() {
        assert!(
            upload_session_url(Provider::Google, "root", "a.docx").contains("uploadType=resumable")
        );
        let ms = upload_session_url(Provider::Microsoft, "ABC123", "a.docx");
        assert!(ms.contains("ABC123"));
        assert!(ms.ends_with("createUploadSession"));
    }
}
