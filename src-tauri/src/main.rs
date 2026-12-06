// BountySwarm — Tauri backend scaffold (Fase T1).
//
// Electron tetap menjadi aplikasi yang berjalan; backend Tauri ini baru
// berisi satu command smoke (`tauri_smoke`) dan akan diisi per-fase
// (T2+: KeyVault, LLM providers, tool runners, MCP server, IPC commands).

#[tauri::command]
fn tauri_smoke() -> String {
    "ok".to_string()
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![tauri_smoke])
        .run(tauri::generate_context!())
        .expect("error while running BountySwarm (Tauri)");
}
