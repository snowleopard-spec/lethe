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
