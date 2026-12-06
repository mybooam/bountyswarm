// BountySwarm — Tauri backend.
//
// Electron tetap menjadi aplikasi yang berjalan; backend Tauri ini
// diisi per-fase (T1: scaffold + smoke command; T3: command settings
// + KeyVault; T7: command pipeline + stores + MCP server + ticker;
// T8: dialog file + HackerOne + update + notifikasi OS + plugin).
//
// CATATAN JUJUR: app crate tidak bisa di-`cargo check` di sandbox
// (gdk-sys, batasan T1) — command di sini belum teruji compile/run.
// Pembuktian hidup butuh run Tauri sungguhan di mesin Bos (Windows).

mod commands;

use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::mcp::{
    client::list_mcp_tools, server::start_mcp_server, server::McpServerOptions,
};
use commands::AppState;
use serde_json::json;
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
fn tauri_smoke() -> String {
    "ok".to_string()
}

fn main() {
    tauri::Builder::default()
        // Plugin T8 (dialog file, notifikasi OS, updater, opener) —
        // izin minimum di `src-tauri/capabilities/default.json`.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Direktori data aplikasi (setara `app.getPath('userData')`
            // di Electron). Settings + scope + schedules dimuat di sini;
            // bila gagal, AppState::new memakai default + mencatat di
            // audit.
            let user_data_dir = app.path().app_data_dir()?;
            let state = Arc::new(AppState::new(user_data_dir.clone()));
            // Versi aplikasi untuk `UpdateState.current_version`.
            {
                let version = app.package_info().version.to_string();
                let mut update_state = commands::lock_or_recover(&state.update_state);
                update_state.current_version = version;
            }
            // Klik notifikasi → fokus jendela utama (port
            // `note.on('click', ...)` Electron; plugin 2.8.1
            // melaporkan tap lewat `Notification::on_action`).
            {
                let handle = app.handle().clone();
                // `notification()` meminjam handle, sedangkan closure
                // `on_action` memindahkan handle ke dalamnya (E0505) —
                // jadi notification() dipanggil pada clone-nya (AppHandle
                // berbasis Arc, clone murah), handle asli masuk closure.
                let _ = handle.clone().notification().on_action(move |_| {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                });
            }
            // Start server MCP lokal (T7): bind 127.0.0.1 port ephemeral,
            // bearer token acak per-launch (di memori saja), ApprovalStore
            // yang SAMA dengan yang dipakai pipeline — persis Electron
            // (`startMcpServer` di main.ts).
            let mcp = start_mcp_server(McpServerOptions {
                bearer_token: state.mcp_bearer_token.clone(),
                approvals: Arc::clone(&state.approval_store),
                run_tool: None,
            })?;
            let mcp_port = mcp.port();
            let mcp_url = mcp.url().to_string();
            *commands::lock_or_recover(&state.mcp_url) = mcp_url.clone();
            *commands::lock_or_recover(&state.mcp_server) = Some(mcp);
            audit(
                &user_data_dir,
                AuditEvent::AppStart,
                &json!({ "mcpPort": mcp_port }),
            );
            // Self-check: tools/list — persis Electron (gagal → audit,
            // aplikasi tetap jalan).
            match list_mcp_tools(&mcp_url, &state.mcp_bearer_token) {
                Ok(tools) => {
                    audit(
                        &user_data_dir,
                        AuditEvent::AppStart,
                        &json!({ "mcpToolsVerified": tools }),
                    );
                }
                Err(e) => {
                    audit(
                        &user_data_dir,
                        AuditEvent::Error,
                        &json!({ "event": "mcp.selfcheck_failed", "error": e.to_string() }),
                    );
                }
            }
            app.manage(state.clone());
            // Ticker jadwal (T7): thread latar — tick pertama 30 detik
            // setelah start, lalu tiap 60 detik. Hanya jalan saat
            // aplikasi terbuka (thread mati bersama proses).
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(30));
                loop {
                    commands::stores_cmds::check_due_schedules(&app_handle);
                    std::thread::sleep(std::time::Duration::from_secs(60));
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tauri_smoke,
            commands::settings::get_settings,
            commands::settings::save_settings,
            commands::keyvault::save_api_key,
            commands::keyvault::delete_api_key,
            commands::keyvault::get_api_key_status,
            commands::pipeline_cmds::execute_command,
            commands::pipeline_cmds::run_full_scan,
            commands::pipeline_cmds::request_tool_run,
            commands::pipeline_cmds::get_agent_status,
            commands::pipeline_cmds::resolve_approval,
            commands::pipeline_cmds::submit_report,
            commands::pipeline_cmds::get_ollama_status,
            commands::stores_cmds::get_scope,
            commands::stores_cmds::save_scope,
            commands::stores_cmds::get_schedules,
            commands::stores_cmds::save_schedule,
            commands::stores_cmds::delete_schedule,
            commands::stores_cmds::run_schedule_now,
            commands::stores_cmds::get_scan_history,
            commands::stores_cmds::delete_scan,
            commands::files_cmds::export_scope,
            commands::files_cmds::import_scope,
            commands::files_cmds::export_history_csv,
            commands::files_cmds::export_backup,
            commands::files_cmds::import_backup,
            commands::files_cmds::export_theme,
            commands::files_cmds::import_theme,
            commands::files_cmds::export_report,
            commands::files_cmds::pick_attachments,
            commands::files_cmds::export_audit_log,
            commands::files_cmds::get_audit_log_info,
            commands::templates_cmds::get_nuclei_templates_status,
            commands::templates_cmds::update_nuclei_templates,
            commands::hackerone_cmds::submit_report_hackerone,
            commands::hackerone_cmds::get_hackerone_reports,
            commands::hackerone_cmds::import_hackerone_reports,
            commands::hackerone_cmds::open_hackerone_report,
            commands::update_cmds::get_update_state,
            commands::update_cmds::check_for_updates,
            commands::update_cmds::download_update,
            commands::update_cmds::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BountySwarm (Tauri)");
}
