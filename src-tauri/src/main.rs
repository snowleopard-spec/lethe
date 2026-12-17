// Lethe: one window, no plugins, one command (log_append, in log.rs). This file holds
// the in-app network blocks (SPEC_B B3 layer 1, B4.3); keep it small enough to review.
mod log;

use std::path::{Path, PathBuf};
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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![log::log_append])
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
                .on_download(|_, event| match event {
                    DownloadEvent::Requested { url, destination: dest } => {
                        let home = std::env::var_os("HOME").map(PathBuf::from);
                        match (allowed_download(&url), home.and_then(|h| destination(&h.join("Downloads"), dest))) {
                            (true, Some(path)) => { *dest = path; true }
                            _ => false,
                        }
                    }
                    _ => true,
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Lethe");
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
