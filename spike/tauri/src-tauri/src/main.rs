// P0 spike only: throwaway. Logs every navigation, new-window and download event,
// blocks anything off the app's own origin, and exits on the /__probe marker.
use std::io::Write;
use std::path::PathBuf;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{WebviewUrl, WebviewWindowBuilder};

fn log(s: &str) {
    let mut o = std::io::stdout();
    let _ = writeln!(o, "[spike] {s}");
    let _ = o.flush();
}

const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn own_origin(u: &tauri::Url) -> bool {
    (u.scheme() == "tauri" && u.host_str() == Some("localhost")) || u.scheme() == "data" || u.scheme() == "about"
        || (u.scheme() == "http" && u.host_str() == Some("tauri.localhost"))
}

fn unique(dir: PathBuf, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() { return p; }
    let (stem, ext) = match name.rfind('.') { Some(i) => (&name[..i], &name[i..]), None => (name, "") };
    (1..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap()
}

fn main() {
    log(&format!("start HOME={}", std::env::var("HOME").unwrap_or_default()));
    tauri::Builder::default()
        .setup(|app| {
            let url = match std::env::var("SPIKE_URL") { Ok(u) => WebviewUrl::External(u.parse().unwrap()), Err(_) => WebviewUrl::App("index.html".into()) };
            WebviewWindowBuilder::new(app, "main", url)
                .title("Lethe spike")
                .inner_size(1280.0, 860.0)
                .incognito(true)
                .disable_drag_drop_handler()
                .on_navigation(|u| {
                    if own_origin(u) && u.path() == "/__probe" {
                        log(&format!("PROBE {}", u.query().unwrap_or("")));
                        std::process::exit(0);
                    }
                    if own_origin(u) && u.path() == "/__log" {
                        log(&format!("LOG {}", u.query().unwrap_or("")));
                        return false;
                    }
                    let ok = own_origin(u);
                    log(&format!("navigation {} -> {}", u, if ok { "allow" } else { "BLOCK" }));
                    ok
                })
                .on_web_resource_request(|req, resp| {
                    let had = resp.headers().contains_key("Content-Security-Policy");
                    if std::env::var("SPIKE_NO_HEADER").is_err() {
                        resp.headers_mut().insert("Content-Security-Policy", tauri::http::HeaderValue::from_static(CSP));
                    }
                    log(&format!("resource {} csp-before={had}", req.uri().path()));
                })
                .on_page_load(|_, p| log(&format!("page-load {:?} {}", p.event(), p.url())))
                .on_new_window(|u, _| {
                    log(&format!("new-window {u} -> BLOCK"));
                    NewWindowResponse::Deny
                })
                .on_download(|_, ev| {
                    match ev {
                        DownloadEvent::Requested { url, destination } => {
                            let name = destination.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "download".into());
                            let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
                            *destination = unique(home.join("Downloads"), &name);
                            let scheme = url.scheme().to_string();
                            log(&format!("download requested scheme={scheme} -> {}", destination.display()));
                        }
                        DownloadEvent::Finished { url, success, .. } => {
                            log(&format!("download finished scheme={} success={success}", url.scheme()));
                        }
                        _ => log("download other event"),
                    }
                    true
                })
                .build()?;
            log("window built");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("run");
}
