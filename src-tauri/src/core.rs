//! Framework-free core logic, mirrored by `src/lib/core.ts` on the
//! interface side. Everything here is pure and unit tested.

use serde::Serialize;

/// Human-readable file size, e.g. 1536 -> "1.5 KB".
pub fn format_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let units = ["KB", "MB", "GB", "TB"];
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if value >= 100.0 {
        format!("{value:.0} {}", units[unit])
    } else {
        let text = format!("{value:.1}");
        format!("{} {}", text.trim_end_matches(".0"), units[unit])
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DestinationCheck {
    pub ok: bool,
    pub reason: Option<String>,
}

/// A destination is usable only with an account, a folder, and room to spare.
pub fn validate_destination(
    account_label: Option<&str>,
    folder: &str,
    total_file_bytes: u64,
    free_bytes: u64,
) -> DestinationCheck {
    let fail = |reason: String| DestinationCheck {
        ok: false,
        reason: Some(reason),
    };
    let Some(label) = account_label else {
        return fail("Choose a drive first.".into());
    };
    if folder.trim().is_empty() {
        return fail("Choose a folder first.".into());
    }
    if total_file_bytes == 0 {
        return fail("Add at least one file.".into());
    }
    if total_file_bytes > free_bytes {
        return fail(format!(
            "Not enough space on {label}. {} free, {} needed.",
            format_bytes(free_bytes),
            format_bytes(total_file_bytes)
        ));
    }
    DestinationCheck {
        ok: true,
        reason: None,
    }
}

/// Upload queue item life cycle. Illegal moves are refused, never guessed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum QueueStatus {
    Waiting,
    Sending,
    Paused,
    Done,
    Failed,
    Cancelled,
}

impl QueueStatus {
    pub fn can_move_to(self, next: QueueStatus) -> bool {
        use QueueStatus::*;
        matches!(
            (self, next),
            (Waiting, Sending)
                | (Waiting, Cancelled)
                | (Sending, Paused)
                | (Sending, Done)
                | (Sending, Failed)
                | (Sending, Cancelled)
                | (Paused, Sending)
                | (Paused, Cancelled)
                | (Failed, Waiting)
                | (Failed, Cancelled)
                | (Cancelled, Waiting)
        )
    }

    pub fn is_active(self) -> bool {
        matches!(
            self,
            QueueStatus::Waiting | QueueStatus::Sending | QueueStatus::Paused
        )
    }
}

/// File/folder paths passed on the command line (Explorer right-click
/// "Send with arkDrop" launches the exe with the chosen path as an
/// argument). The first entry is the program itself; flags are ignored;
/// everything else is a path, kept exactly as given so spaces and
/// Unicode survive.
pub fn extract_cli_paths(argv: &[String]) -> Vec<String> {
    argv.iter()
        .skip(1)
        .filter(|arg| !arg.is_empty() && !arg.starts_with('-'))
        .cloned()
        .collect()
}

/// Chunk size for resumable uploads. Google requires multiples of 256 KB;
/// Microsoft Graph accepts ranges up to 60 MiB and recommends 5-10 MiB.
pub const GOOGLE_CHUNK_BYTES: u64 = 16 * 1024 * 1024;

/// Files uploading side by side; the rest wait their turn.
pub const MAX_PARALLEL_UPLOADS: usize = 5;
pub const MICROSOFT_CHUNK_BYTES: u64 = 10 * 1024 * 1024;

/// Split a file size into (offset, length) upload ranges.
pub fn chunk_ranges(total_bytes: u64, chunk_bytes: u64) -> Vec<(u64, u64)> {
    if total_bytes == 0 || chunk_bytes == 0 {
        return Vec::new();
    }
    let mut ranges = Vec::new();
    let mut offset = 0;
    while offset < total_bytes {
        let length = chunk_bytes.min(total_bytes - offset);
        ranges.push((offset, length));
        offset += length;
    }
    ranges
}

/// Choose the Google desktop client secret for this build.
///
/// Production installers embed the secret at compile time (injected by
/// CI from a repository secret, never committed to source). Developer
/// builds have nothing embedded and fall back to the secret the owner
/// saved in Windows Credential Manager. Embedded wins so a production
/// install never depends on per-machine setup. Blank values count as
/// absent. The value is never logged or returned to the interface.
pub fn resolve_client_secret(
    embedded: Option<&str>,
    stored: Option<String>,
) -> Option<String> {
    if let Some(secret) = embedded.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(secret.to_string());
    }
    stored
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_sizes() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1536), "1.5 KB");
        assert_eq!(format_bytes(5 * 1024 * 1024), "5 MB");
        assert_eq!(format_bytes(2_576_980_378), "2.4 GB");
    }

    #[test]
    fn destination_validation() {
        assert!(validate_destination(Some("Personal Drive"), "Documents", 1024, 1 << 30).ok);
        assert!(!validate_destination(None, "Documents", 1, 1).ok);
        assert!(!validate_destination(Some("Personal Drive"), " ", 1, 1).ok);
        assert!(!validate_destination(Some("Personal Drive"), "Documents", 0, 1).ok);
        let overflow = validate_destination(Some("Personal Drive"), "Documents", 10, 5);
        assert!(!overflow.ok);
        assert!(overflow.reason.unwrap().contains("Not enough space"));
    }

    #[test]
    fn queue_life_cycle() {
        use QueueStatus::*;
        assert!(Waiting.can_move_to(Sending));
        assert!(Sending.can_move_to(Paused));
        assert!(Paused.can_move_to(Sending));
        assert!(Sending.can_move_to(Done));
        assert!(Failed.can_move_to(Waiting));
        assert!(!Done.can_move_to(Sending));
        assert!(!Waiting.can_move_to(Done));
        assert!(!Paused.can_move_to(Done));
        assert!(Sending.is_active());
        assert!(!Done.is_active());
    }

    #[test]
    fn client_secret_resolution_order() {
        // Production: embedded secret wins over any stored one.
        assert_eq!(
            resolve_client_secret(Some("embedded-value"), Some("stored-value".into())),
            Some("embedded-value".to_string())
        );
        // Developer build: nothing embedded, stored secret is used.
        assert_eq!(
            resolve_client_secret(None, Some("stored-value".into())),
            Some("stored-value".to_string())
        );
        // Blank embedded value (misconfigured CI) falls back to stored.
        assert_eq!(
            resolve_client_secret(Some("   "), Some("stored-value".into())),
            Some("stored-value".to_string())
        );
        // Neither present: sign-in setup is still needed.
        assert_eq!(resolve_client_secret(None, None), None);
        assert_eq!(resolve_client_secret(Some(""), Some("  ".into())), None);
    }

    #[test]
    fn cli_paths_skip_program_and_flags() {
        let argv: Vec<String> = [
            "arkDrop.exe",
            "C:\\Users\\me\\My Documents\\report final.docx",
            "--some-flag",
            "D:\\Photos\\café \\u{1f4f7}.jpg",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(
            extract_cli_paths(&argv),
            vec![
                "C:\\Users\\me\\My Documents\\report final.docx".to_string(),
                "D:\\Photos\\café \\u{1f4f7}.jpg".to_string(),
            ]
        );
        assert!(extract_cli_paths(&["arkDrop.exe".to_string()]).is_empty());
        assert!(extract_cli_paths(&[]).is_empty());
    }

    #[test]
    fn chunking_covers_the_whole_file() {
        let ranges = chunk_ranges(25 * 1024 * 1024, GOOGLE_CHUNK_BYTES);
        assert_eq!(ranges.len(), 2);
        assert_eq!(
            ranges.iter().map(|(_, len)| len).sum::<u64>(),
            25 * 1024 * 1024
        );
        assert_eq!(ranges[0], (0, GOOGLE_CHUNK_BYTES));
        assert!(chunk_ranges(0, GOOGLE_CHUNK_BYTES).is_empty());
        // Google chunk sizes must stay a multiple of 256 KB.
        assert_eq!(GOOGLE_CHUNK_BYTES % (256 * 1024), 0);
        assert_eq!(GOOGLE_CHUNK_BYTES, 16 * 1024 * 1024);
        assert_eq!(MAX_PARALLEL_UPLOADS, 5);
    }
}
