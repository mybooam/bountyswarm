//! Command template Nuclei — port handler
//! `bounty:get-nuclei-templates-status` dan
//! `bounty:update-nuclei-templates` dari `electron/main.ts`
//! (Fase T8).
//!
//! Status + unduhan memakai runner core T5
//! (`get_templates_status` / `update_official_templates` dengan
//! `SystemExec` — `nuclei -update-templates`, timeout 10 menit,
//! output dipotong 2000 karakter terakhir). Single-flight
//! dipertahankan: unduhan kedua selagi satu berjalan →
//! `templates.updateInProgress` (persis Electron yang memakai
//! flag module-level `templatesUpdating`).
//!
//! Command-command ini BELUM teruji compile/run (app crate tidak
//! bisa cargo check di sandbox, batasan T1) — verifikasi di sini
//! hanya struktural (rustfmt + verify script + kontrak nama
//! dengan bridge).

use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::tools::exec::SystemExec;
use bountyswarm_core::tools::runners::{
    get_templates_status, update_official_templates, TemplatesStatus,
};
use serde::Serialize;
use serde_json::json;
use tauri::State;

use super::{lock_or_recover, map_tool_error, AppState, CommandError};

/// `{ok, status, output}` — bentuk `update-nuclei-templates`
/// Electron.
#[derive(Debug, Serialize)]
pub struct UpdateTemplatesResponse {
    pub ok: bool,
    pub status: TemplatesStatus,
    pub output: String,
}

/// Status template Nuclei (bawaan vs resmi).
#[tauri::command]
pub fn get_nuclei_templates_status() -> TemplatesStatus {
    get_templates_status()
}

/// Unduh/perbarui template resmi. Satu unduhan dalam satu waktu.
#[tauri::command]
pub async fn update_nuclei_templates(
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateTemplatesResponse, CommandError> {
    {
        let mut updating = lock_or_recover(&state.templates_updating);
        if *updating {
            return Err(CommandError::coded(
                "templates.updateInProgress",
                "Pembaruan template Nuclei sedang berjalan.",
            ));
        }
        *updating = true;
    }
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    // Unduhan bisa makan waktu sampai 10 menit (timeout core) —
    // jalankan di thread blokir supaya tidak memblokir runtime.
    let result = tauri::async_runtime::spawn_blocking(|| update_official_templates(&SystemExec))
        .await
        .map_err(|e| {
            CommandError::raw(
                "templates.updateFailed",
                format!("Pembaruan template dibatalkan: {e}"),
            )
        })?;
    *lock_or_recover(&state.templates_updating) = false;
    match result {
        Ok(update) => {
            let status = get_templates_status();
            audit(
                &user_data_dir,
                AuditEvent::TemplatesUpdated,
                &json!({ "officialCount": status.official_count, "officialVersion": status.official_version.clone().unwrap_or_default() }),
            );
            Ok(UpdateTemplatesResponse {
                ok: true,
                status,
                output: update.output,
            })
        }
        Err(e) => {
            audit(
                &user_data_dir,
                AuditEvent::TemplatesUpdateFailed,
                &json!({ "error": e.to_string() }),
            );
            Err(map_tool_error(e))
        }
    }
}
