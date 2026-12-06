// BountySwarm — Tauri backend.
//
// Electron tetap menjadi aplikasi yang berjalan; backend Tauri ini
// diisi per-fase (T1: scaffold + smoke command; T3: command settings
// + KeyVault di `commands/`).
//
// CATATAN JUJUR: app crate tidak bisa di-`cargo check` di sandbox
// (gdk-sys, batasan T1) — command di sini belum teruji compile/run.
// Pembuktian hidup butuh run Tauri sungguhan di mesin Bos (Windows).

mod commands;

use commands::AppState;
use tauri::Manager;

#[tauri::command]
fn tauri_smoke() -> String {
    "ok".to_string()
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // Direktori data aplikasi (setara `app.getPath('userData')`
            // di Electron). Settings dimuat di sini; bila gagal,
            // AppState::new memakai default + mencatat di audit.
            let user_data_dir = app.path().app_data_dir()?;
            app.manage(AppState::new(user_data_dir));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tauri_smoke,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::keyvault::save_api_key,
            commands::keyvault::delete_api_key,
            commands::keyvault::get_api_key_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BountySwarm (Tauri)");
}
