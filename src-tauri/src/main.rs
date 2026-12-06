// BountySwarm — Tauri backend.
//
// Electron tetap menjadi aplikasi yang berjalan; backend Tauri ini
// diisi per-fase (T1: scaffold + smoke command; T3: command settings
// + KeyVault; T7: command pipeline + stores + MCP server + ticker).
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

#[tauri::command]
fn tauri_smoke() -> String {
    "ok".to_string()
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // Direktori data aplikasi (setara `app.getPath('userData')`
            // di Electron). Settings + scope + schedules dimuat di sini;
            // bila gagal, AppState::new memakai default + mencatat di
            // audit.
            let user_data_dir = app.path().app_data_dir()?;
            let state = Arc::new(AppState::new(user_data_dir.clone()));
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running BountySwarm (Tauri)");
}
