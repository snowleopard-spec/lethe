// The app's one command (SPEC_B B4.4, amended): append diagnostic lines to the app's own
// log file, ~/Library/Logs/Lethe/lethe.log inside the sandbox container. The page sends
// content-free lines (src/log.ts); this side only limits what it writes: at most 200
// lines per call, 2,000 characters per line, no control characters, and the file is
// rotated to lethe.1.log at 5 MB, so a misbehaving page can't fill the disk.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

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
    let _ = append(&dir, &lines);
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
