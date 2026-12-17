fn main() {
    // Commands must be granted by a capability (capabilities/main.json grants only this one).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["log_append"])),
    )
    .expect("tauri build script failed");
}
