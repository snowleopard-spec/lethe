// Lethe: one window, no plugins, two commands (log_append, log_export, in log.rs). This file holds
// the in-app network blocks (SPEC_B B3 layer 1, B4.3); keep it small enough to review.
mod log;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::http::HeaderValue;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

/// The `index.html` meta policy plus frame-ancestors. Set on *every* response: Tauri
/// sends its CSP only with HTML, and workers take their policy from their own script.
/// tests/unit/csp.test.ts checks this matches index.html.
const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn own_origin(u: &Url) -> bool {
    u.scheme() == "tauri" && u.host_str() == Some("localhost")
}

/// Only the page's own blob: URLs and data: URLs may be saved.
fn allowed_download(u: &Url) -> bool {
    u.scheme() == "data" || u.as_str().starts_with("blob:tauri://localhost/")
}

/// ~/Downloads/<name>, never overwriting: "a.pdf" → "a (1).pdf", "a (2).pdf", …
fn destination(dir: &Path, suggested: &Path) -> Option<PathBuf> {
    let name = suggested.file_name()?.to_str()?.trim();
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\', ':']) {
        return None;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (0..1000)
        .map(|n| if n == 0 { dir.join(name) } else { dir.join(format!("{stem} ({n}){ext}")) })
        .find(|p| !p.exists())
}

/// A JSON string literal for `s`, safe to embed in a script.
fn js_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if c.is_control() || c == '\u{2028}' || c == '\u{2029}' || c == '<' || c == '>' => {
                out.push_str(&format!("\\u{:04x}", c as u32))
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The script that tells the page how a download ended (`window.__letheDownloadDone`,
/// in src/ui/app.ts): whether it was saved, the file name in ~/Downloads, its size on disk.
fn download_done_js(ok: bool, name: Option<&str>, bytes: Option<u64>) -> String {
    format!(
        "window.__letheDownloadDone && window.__letheDownloadDone({{ok:{},name:{},bytes:{}}})",
        ok,
        name.map(js_string).unwrap_or_else(|| "null".into()),
        bytes.map(|b| b.to_string()).unwrap_or_else(|| "null".into()),
    )
}

fn main() {
    // Destinations chosen at Requested, by download URL: on macOS, Finished has no path.
    let pending: Arc<Mutex<HashMap<String, PathBuf>>> = Arc::default();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![log::log_append, log::log_export])
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Lethe")
                .inner_size(1360.0, 880.0)
                .min_inner_size(900.0, 600.0)
                .incognito(true) // non-persistent WebKit data store
                .disable_drag_drop_handler() // drops go to the page (wireDrop)
                .on_web_resource_request(|_, resp| {
                    #[cfg(debug_assertions)] // B6.3 control run only: show the probe can see a leak
                    if std::env::var_os("LETHE_PROBE_NO_CSP").is_some() { return; }
                    resp.headers_mut().insert("Content-Security-Policy", HeaderValue::from_static(CSP));
                })
                .on_navigation(|u| {
                    #[cfg(debug_assertions)]
                    if own_origin(u) && u.path() == "/__probe" {
                        println!("LETHE_PROBE {}", u.query().unwrap_or(""));
                        std::process::exit(0);
                    }
                    own_origin(u)
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(move |webview, event| match event {
                    DownloadEvent::Requested { url, destination: dest } => {
                        let home = std::env::var_os("HOME").map(PathBuf::from);
                        match (allowed_download(&url), home.and_then(|h| destination(&h.join("Downloads"), dest))) {
                            (true, Some(path)) => {
                                pending.lock().unwrap().insert(url.to_string(), path.clone());
                                *dest = path;
                                true
                            }
                            _ => {
                                let _ = webview.eval(download_done_js(false, None, None));
                                false
                            }
                        }
                    }
                    DownloadEvent::Finished { url, path, success } => {
                        // Confirm on disk: the file is there, and how big it is.
                        let path = pending.lock().unwrap().remove(url.as_str()).or(path);
                        let size = path.as_ref().and_then(|p| std::fs::metadata(p).ok()).filter(|m| m.is_file()).map(|m| m.len());
                        let name = path.as_ref().and_then(|p| p.file_name()).and_then(|n| n.to_str());
                        let _ = webview.eval(download_done_js(success && size.is_some(), name, size));
                        true
                    }
                    _ => true,
                })
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Lethe")
        .run(|_, event| {
            // Save the log for the owner's other account when the app quits (2026-12-21).
            if let tauri::RunEvent::Exit = event {
                let _ = log::log_export();
            }
        });
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
