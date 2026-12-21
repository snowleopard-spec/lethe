// The app's two commands (SPEC_B B4.4, amended): `log_append` appends diagnostic lines to
// the app's own log file, ~/Library/Logs/Lethe/lethe.log inside the sandbox container; the
// page sends content-free lines (src/log.ts) and this side only limits what it writes: at
// most 200 lines per call, 2,000 characters per line, no control characters, rotated to
// lethe.1.log at 5 MB. `log_export` (also run when the app quits) moves that log to
// /Users/Shared/Lethe-logs/<UTC stamp>Z-lethe.log for the owner's other account to read
// (2026-12-21, replacing the send-logs script), then starts a fresh log.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// The one folder outside the container the app may write (Entitlements.plist).
pub const EXPORT_DIR: &str = "/Users/Shared/Lethe-logs";

/// Appends and exports never interleave.
static LOCK: Mutex<()> = Mutex::new(());

const MAX_LINES: usize = 200;
const MAX_LINE: usize = 2_000;
const MAX_FILE: u64 = 5 * 1024 * 1024;

pub fn log_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Logs/Lethe"))
}

pub fn clean(line: &str) -> String {
    line.chars().filter(|c| !c.is_control()).take(MAX_LINE).collect()
}

#[tauri::command]
pub fn log_append(lines: Vec<String>) {
    let Some(dir) = log_dir() else { return };
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _ = append(&dir, &lines);
}

/// Save the log to EXPORT_DIR. Ok(Some(file name)), Ok(None) when there was nothing new.
#[tauri::command]
pub fn log_export() -> Result<Option<String>, String> {
    let dir = log_dir().ok_or("no home folder")?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    export(&dir, Path::new(EXPORT_DIR), &utc_stamp(SystemTime::now())).map_err(|e| e.to_string())
}

/// `YYYYMMDD-HHMMSS` in UTC (the sandbox has no time-zone crate; the name ends in `Z`).
pub fn utc_stamp(t: SystemTime) -> String {
    let secs = t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}", rem / 3_600, rem % 3_600 / 60, rem % 60)
}

/// Move lethe.1.log + lethe.log from `dir` into one new file in `dest`, then remove them.
pub fn export(dir: &Path, dest: &Path, stamp: &str) -> std::io::Result<Option<String>> {
    let mut text = Vec::new();
    let parts = [dir.join("lethe.1.log"), dir.join("lethe.log")];
    for p in &parts {
        if let Ok(b) = fs::read(p) { text.extend_from_slice(&b); }
    }
    if text.is_empty() { return Ok(None); }
    fs::create_dir_all(dest)?;
    let mut n = 0;
    let (name, mut f) = loop {
        let name = if n == 0 { format!("{stamp}Z-lethe.log") } else { format!("{stamp}Z-{n}-lethe.log") };
        match OpenOptions::new().write(true).create_new(true).open(dest.join(&name)) {
            Ok(f) => break (name, f),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 100 => n += 1,
            Err(e) => return Err(e),
        }
    };
    f.write_all(&text)?;
    f.sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dest.join(&name), fs::Permissions::from_mode(0o644));
    }
    for p in &parts { let _ = fs::remove_file(p); }
    Ok(Some(name))
}

pub fn append(dir: &std::path::Path, lines: &[String]) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join("lethe.log");
    if fs::metadata(&path).map(|m| m.len() > MAX_FILE).unwrap_or(false) {
        fs::rename(&path, dir.join("lethe.1.log"))?;
    }
    let mut f = OpenOptions::new().create(true).append(true).open(&path)?;
    let mut buf = String::new();
    for l in lines.iter().take(MAX_LINES) {
        buf.push_str(&clean(l));
        buf.push('\n');
    }
    f.write_all(buf.as_bytes())
}
