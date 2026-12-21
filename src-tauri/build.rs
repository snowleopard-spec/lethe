fn main() {
    // Commands must be granted by a capability (capabilities/main.json grants exactly these).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["log_append", "log_export"])),
    )
    .expect("tauri build script failed");
}
