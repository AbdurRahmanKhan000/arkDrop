//! Secret storage.
//!
//! On Windows every secret (the Google client secret and each account's
//! refresh token) lives in Windows Credential Manager via the `keyring`
//! crate. Secrets are never written to files, settings, logs, or the
//! interface. On other platforms (development and tests only) an
//! in-memory store is used so nothing touches disk there either.

#[cfg(windows)]
mod imp {
    const SERVICE: &str = "arkDrop";

    pub fn set(key: &str, value: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(SERVICE, key)
            .map_err(|_| "Could not open Windows Credential Manager.".to_string())?;
        entry
            .set_password(value)
            .map_err(|_| "Could not save to Windows Credential Manager.".to_string())
    }

    pub fn get(key: &str) -> Option<String> {
        keyring::Entry::new(SERVICE, key).ok()?.get_password().ok()
    }

    pub fn delete(key: &str) {
        if let Ok(entry) = keyring::Entry::new(SERVICE, key) {
            let _ = entry.delete_credential();
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::collections::HashMap;
    use std::sync::Mutex;

    static STORE: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    pub fn set(key: &str, value: &str) -> Result<(), String> {
        let mut guard = STORE.lock().unwrap();
        guard
            .get_or_insert_with(HashMap::new)
            .insert(key.to_string(), value.to_string());
        Ok(())
    }

    pub fn get(key: &str) -> Option<String> {
        STORE
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|map| map.get(key).cloned())
    }

    pub fn delete(key: &str) {
        if let Some(map) = STORE.lock().unwrap().as_mut() {
            map.remove(key);
        }
    }
}

pub use imp::{delete, get, set};

pub const GOOGLE_SECRET_KEY: &str = "google-client-secret";
pub const ACCOUNTS_INDEX_KEY: &str = "google-accounts-index";

pub fn refresh_token_key(account_id: &str) -> String {
    format!("google-refresh:{account_id}")
}
