use super::*;

#[test]
fn downloads_only_from_own_blobs_and_data() {
    let ok = |s: &str| allowed_download(&Url::parse(s).unwrap());
    assert!(ok("blob:tauri://localhost/2f0c-11"));
    assert!(ok("data:application/pdf;base64,AAAA"));
    assert!(!ok("https://example.com/a.pdf"));
    assert!(!ok("blob:https://example.com/2f0c"));
    assert!(!ok("tauri://localhost/fixture.pdf"));
}

#[test]
fn navigation_only_to_own_origin() {
    let ok = |s: &str| own_origin(&Url::parse(s).unwrap());
    assert!(ok("tauri://localhost/"));
    assert!(ok("tauri://localhost/index.html"));
    assert!(!ok("https://example.com/"));
    assert!(!ok("tauri://evil/"));
    assert!(!ok("file:///etc/passwd"));
}

#[test]
fn destination_never_overwrites_and_rejects_bad_names() {
    let dir = std::env::temp_dir().join(format!("lethe-dest-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let d = |n: &str| destination(&dir, Path::new(n));
    assert_eq!(d("a_redacted.pdf"), Some(dir.join("a_redacted.pdf")));
    std::fs::write(dir.join("a_redacted.pdf"), b"x").unwrap();
    assert_eq!(d("a_redacted.pdf"), Some(dir.join("a_redacted (1).pdf")));
    std::fs::write(dir.join("a_redacted (1).pdf"), b"x").unwrap();
    assert_eq!(d("a_redacted.pdf"), Some(dir.join("a_redacted (2).pdf")));
    assert_eq!(d("/tmp/sub/b.pdf"), Some(dir.join("b.pdf"))); // only the file name is used
    assert_eq!(d(".hidden"), None);
    assert_eq!(d(""), None);
    assert_eq!(d("a:b.pdf"), None);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn log_append_limits_and_rotates() {
    let dir = std::env::temp_dir().join(format!("lethe-log-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let many: Vec<String> = (0..500).map(|i| format!("line {i}\nwith\u{7}control")).collect();
    log::append(&dir, &many).unwrap();
    let text = std::fs::read_to_string(dir.join("lethe.log")).unwrap();
    assert_eq!(text.lines().count(), 200);
    assert_eq!(text.lines().next().unwrap(), "line 0withcontrol");
    assert_eq!(log::clean(&"x".repeat(5000)).len(), 2000);
    std::fs::write(dir.join("lethe.log"), vec![b'a'; 6 * 1024 * 1024]).unwrap();
    log::append(&dir, &["after".into()]).unwrap();
    assert!(dir.join("lethe.1.log").exists());
    assert_eq!(std::fs::read_to_string(dir.join("lethe.log")).unwrap(), "after\n");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn download_done_script_escapes_the_name() {
    assert_eq!(
        download_done_js(true, Some("a_redacted (1).pdf"), Some(42)),
        "window.__letheDownloadDone && window.__letheDownloadDone({ok:true,name:\"a_redacted (1).pdf\",bytes:42})"
    );
    assert_eq!(download_done_js(false, None, None), "window.__letheDownloadDone && window.__letheDownloadDone({ok:false,name:null,bytes:null})");
    // Quotes, backslashes, line separators and angle brackets can't break out of the string.
    assert_eq!(js_string("x\"};alert(1)//\\\u{2028}</script>"), "\"x\\\"};alert(1)//\\\\\\u2028\\u003c/script\\u003e\"");
}

#[test]
fn utc_stamp_formats_civil_time() {
    use std::time::{Duration, UNIX_EPOCH};
    assert_eq!(log::utc_stamp(UNIX_EPOCH), "19700101-000000");
    // 2026-12-21T11:24:33Z
    assert_eq!(log::utc_stamp(UNIX_EPOCH + Duration::from_secs(1_797_852_273)), "20261221-112433");
    // 2024-02-29T23:59:59Z (leap day)
    assert_eq!(log::utc_stamp(UNIX_EPOCH + Duration::from_secs(1_709_251_199)), "20240229-235959");
}

#[test]
fn export_moves_the_log_and_never_overwrites() {
    let base = std::env::temp_dir().join(format!("lethe-export-{}", std::process::id()));
    let (dir, dest) = (base.join("logs"), base.join("shared"));
    std::fs::create_dir_all(&dir).unwrap();
    assert_eq!(log::export(&dir, &dest, "20261221-112433").unwrap(), None); // nothing to save
    std::fs::write(dir.join("lethe.1.log"), "a\n").unwrap();
    std::fs::write(dir.join("lethe.log"), "b\n").unwrap();
    let name = log::export(&dir, &dest, "20261221-112433").unwrap().unwrap();
    assert_eq!(name, "20261221-112433Z-lethe.log");
    assert_eq!(std::fs::read_to_string(dest.join(&name)).unwrap(), "a\nb\n");
    assert!(!dir.join("lethe.log").exists() && !dir.join("lethe.1.log").exists());
    log::append(&dir, &["c".to_string()]).unwrap();
    let second = log::export(&dir, &dest, "20261221-112433").unwrap().unwrap();
    assert_eq!(second, "20261221-112433Z-1-lethe.log");
    assert_eq!(std::fs::read_to_string(dest.join(&second)).unwrap(), "c\n");
    std::fs::remove_dir_all(&base).unwrap();
}
