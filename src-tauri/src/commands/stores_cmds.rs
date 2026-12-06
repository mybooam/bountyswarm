//! Command stores + jadwal — port handler `bounty:get-scope`,
//! `bounty:save-scope`, `bounty:get-schedules`,
//! `bounty:save-schedule`, `bounty:delete-schedule`,
//! `bounty:run-schedule-now`, `bounty:get-scan-history`,
//! `bounty:delete-scan`, dan ticker `checkDueSchedules` dari
//! `electron/main.ts` (Fase T7).
//!
//! Jadwal hanya jalan saat aplikasi terbuka (tidak ada daemon latar):
//! ticker adalah thread latar yang tick tiap 60 detik (pertama 30 detik
//! setelah start), persis Electron. Run yang jatuh tempo dimajukan
//! `nextRunAt`-nya DULU (sebelum run) supaya crash tidak memicu run
//! berulang; bila pipeline sedang berjalan, run dilewati + audit
//! `schedule.skipped`.
//!
//! Command-command ini BELUM teruji compile/run (app crate tidak bisa
//! cargo check di sandbox, batasan T1) — verifikasi di sini hanya
//! struktural (rustfmt + verify script + kontrak nama dengan bridge).

use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::pipeline::{ApprovalMode, FullScanResult};
use bountyswarm_core::scope::ScopeFile;
use bountyswarm_core::stores::history::{delete_scan as core_delete_scan, load_history};
use bountyswarm_core::stores::schedules::{
    advance_schedule, build_schedule_steps, is_schedule_due, save_schedules, upsert_schedule,
    Schedule,
};
use bountyswarm_core::stores::scope::save_scope as core_save_scope;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use super::notifications::notify_scan_completed;
use super::pipeline_cmds::run_full_scan_blocking;
use super::{lock_or_recover, map_tool_error, now_millis, AppState, CommandError};

/// `{ok, scope}` — bentuk yang sama dengan handler Electron.
#[derive(Debug, Serialize)]
pub struct SaveScopeResponse {
    pub ok: bool,
    pub scope: ScopeFile,
}

/// `{ok, schedules}` — bentuk yang sama dengan handler Electron.
#[derive(Debug, Serialize)]
pub struct SaveScheduleResponse {
    pub ok: bool,
    pub schedules: Vec<Schedule>,
}

/// `{ok, history}` — bentuk yang sama dengan handler Electron.
#[derive(Debug, Serialize)]
pub struct DeleteScanResponse {
    pub ok: bool,
    pub history: Vec<bountyswarm_core::pipeline::ScanRecord>,
}

/// Scope program saat ini (salinan in-memory).
#[tauri::command]
pub fn get_scope(state: State<'_, Arc<AppState>>) -> ScopeFile {
    lock_or_recover(&state.scope).clone()
}

/// Validasi + simpan scope ke scope.json, perbarui cermin in-memory.
#[tauri::command]
pub fn save_scope(
    state: State<'_, Arc<AppState>>,
    scope: serde_json::Value,
) -> Result<SaveScopeResponse, CommandError> {
    let user_data_dir = state.user_data_dir.clone();
    let saved = core_save_scope(&user_data_dir, &scope).map_err(map_tool_error)?;
    *lock_or_recover(&state.scope) = saved.clone();
    audit(
        &user_data_dir,
        AuditEvent::ScopeSaved,
        &json!({ "programs": saved.programs.len() }),
    );
    Ok(SaveScopeResponse {
        ok: true,
        scope: saved,
    })
}

/// Daftar jadwal saat ini (salinan in-memory).
#[tauri::command]
pub fn get_schedules(state: State<'_, Arc<AppState>>) -> Vec<Schedule> {
    lock_or_recover(&state.schedules).clone()
}

/// Simpan (buat baru / perbarui) satu jadwal — port logika
/// `bounty:save-schedule`: jadwal lama mempertahankan `createdAt` +
/// `lastRunAt`; `nextRunAt` dihitung ulang hanya bila target/jam/
/// frekuensi/hari berubah; jadwal baru ditolak bila sudah 20.
#[tauri::command]
pub fn save_schedule(
    state: State<'_, Arc<AppState>>,
    input: serde_json::Value,
) -> Result<SaveScheduleResponse, CommandError> {
    let user_data_dir = state.user_data_dir.clone();
    let now_ms = now_millis();
    let input_id = input
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    // Jadwal baru bila id kosong (akan digenerate) atau id belum ada.
    let is_new = {
        let schedules = lock_or_recover(&state.schedules);
        input_id.is_empty() || !schedules.iter().any(|s| s.id == input_id)
    };
    let updated = {
        let schedules = lock_or_recover(&state.schedules);
        upsert_schedule(&schedules, &input, now_ms).map_err(map_tool_error)?
    };
    let saved = save_schedules(&user_data_dir, &updated).map_err(map_tool_error)?;
    let saved_schedule = if input_id.is_empty() {
        saved.last().cloned()
    } else {
        saved.iter().find(|s| s.id == input_id).cloned()
    };
    *lock_or_recover(&state.schedules) = saved.clone();
    if let Some(s) = saved_schedule {
        if is_new {
            audit(
                &user_data_dir,
                AuditEvent::ScheduleCreated,
                &json!({ "scheduleId": s.id, "name": s.name, "target": s.target }),
            );
        } else {
            audit(
                &user_data_dir,
                AuditEvent::ScheduleUpdated,
                &json!({ "scheduleId": s.id, "name": s.name, "enabled": s.enabled }),
            );
        }
    }
    Ok(SaveScheduleResponse {
        ok: true,
        schedules: saved,
    })
}

/// Hapus satu jadwal.
#[tauri::command]
pub fn delete_schedule(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<SaveScheduleResponse, CommandError> {
    if id.is_empty() {
        return Err(CommandError::coded(
            "schedule.invalidId",
            "ID jadwal tidak valid.",
        ));
    }
    let user_data_dir = state.user_data_dir.clone();
    let updated = {
        let schedules = lock_or_recover(&state.schedules);
        if !schedules.iter().any(|s| s.id == id) {
            return Err(CommandError::coded(
                "schedule.notFound",
                "Jadwal tidak ditemukan.",
            ));
        }
        schedules
            .iter()
            .filter(|s| s.id != id)
            .cloned()
            .collect::<Vec<_>>()
    };
    let saved = save_schedules(&user_data_dir, &updated).map_err(map_tool_error)?;
    *lock_or_recover(&state.schedules) = saved.clone();
    audit(
        &user_data_dir,
        AuditEvent::ScheduleDeleted,
        &json!({ "scheduleId": id }),
    );
    Ok(SaveScheduleResponse {
        ok: true,
        schedules: saved,
    })
}

/// Jalankan satu jadwal sekarang (pipeline preapproved), lalu majukan
/// `nextRunAt`-nya — port `bounty:run-schedule-now`.
#[tauri::command]
pub async fn run_schedule_now(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    id: String,
) -> Result<FullScanResult, CommandError> {
    if id.is_empty() {
        return Err(CommandError::coded(
            "schedule.invalidIdRun",
            "ID jadwal tidak valid.",
        ));
    }
    let state = state.inner().clone();
    let sched = {
        let schedules = lock_or_recover(&state.schedules);
        schedules.iter().find(|s| s.id == id).cloned()
    };
    let Some(sched) = sched else {
        return Err(CommandError::coded(
            "schedule.notFound",
            "Jadwal tidak ditemukan.",
        ));
    };
    let steps = build_schedule_steps(&sched);
    let app2 = app.clone();
    let state2 = state.clone();
    let sched2 = sched.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_full_scan_blocking(
            &app2,
            &state2,
            &sched2.target,
            &steps,
            ApprovalMode::Preapproved {
                schedule_id: sched2.id.clone(),
                schedule_name: Some(sched2.name.clone()),
            },
        )
    })
    .await
    .map_err(|e| CommandError::raw("schedule.runFailed", format!("Run jadwal gagal: {e}")))?
    .map_err(map_tool_error)?;
    // Notifikasi OS (T8): run terjadwal — judul terjadwal + prefix
    // nama jadwal, seperti Electron.
    notify_scan_completed(
        &app,
        &state,
        &result.target,
        &result.analysis.findings,
        true,
        Some(&sched.name),
    );
    // Majukan jadwal (setelah run berhasil — sama seperti Electron).
    let now_ms = now_millis();
    {
        let mut schedules = lock_or_recover(&state.schedules);
        if let Some(s) = schedules.iter_mut().find(|s| s.id == id) {
            let advanced = advance_schedule(s, now_ms).map_err(map_tool_error)?;
            *s = advanced;
        }
        save_schedules(&state.user_data_dir, &schedules).map_err(map_tool_error)?;
    }
    audit(
        &state.user_data_dir,
        AuditEvent::ScheduleRan,
        &json!({ "scheduleId": id, "target": sched.target, "manual": true, "findings": result.analysis.findings.len() }),
    );
    Ok(result)
}

/// Riwayat scan dari disk.
#[tauri::command]
pub fn get_scan_history(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<bountyswarm_core::pipeline::ScanRecord>, CommandError> {
    load_history(&state.user_data_dir).map_err(map_tool_error)
}

/// Hapus satu entri riwayat.
#[tauri::command]
pub fn delete_scan(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<DeleteScanResponse, CommandError> {
    if id.is_empty() {
        return Err(CommandError::coded(
            "history.invalidId",
            "ID riwayat tidak valid.",
        ));
    }
    let user_data_dir = state.user_data_dir.clone();
    let kept = core_delete_scan(&user_data_dir, &id).map_err(map_tool_error)?;
    audit(
        &user_data_dir,
        AuditEvent::ScanDeleted,
        &json!({ "scanId": id }),
    );
    Ok(DeleteScanResponse {
        ok: true,
        history: kept,
    })
}

/// Tick jadwal — port `checkDueSchedules` di `electron/main.ts`.
/// Dipanggil thread ticker tiap 60 detik (+ sekali 30 detik setelah
/// start). Bila server MCP belum jalan atau pipeline sedang berjalan,
/// tick dilewati tanpa antre.
pub fn check_due_schedules(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let mcp_url = lock_or_recover(&state.mcp_url).clone();
    if mcp_url.is_empty() || state.pipeline_runner.is_running() {
        return;
    }
    let now_ms = now_millis();
    let due: Vec<Schedule> = {
        let schedules = lock_or_recover(&state.schedules);
        schedules
            .iter()
            .filter(|s| is_schedule_due(s, now_ms))
            .cloned()
            .collect()
    };
    for sched in due {
        if state.pipeline_runner.is_running() {
            audit(
                &state.user_data_dir,
                AuditEvent::ScheduleSkipped,
                &json!({ "scheduleId": sched.id, "reason": "scan sedang berjalan" }),
            );
            break;
        }
        // Majukan nextRunAt DULU (sebelum run) supaya crash/tutup
        // aplikasi tidak memicu run berulang di tick berikutnya.
        let advanced = match advance_schedule(&sched, now_ms) {
            Ok(a) => a,
            Err(e) => {
                audit(
                    &state.user_data_dir,
                    AuditEvent::ScheduleRunFailed,
                    &json!({ "scheduleId": sched.id, "error": e.to_string() }),
                );
                continue;
            }
        };
        {
            let mut schedules = lock_or_recover(&state.schedules);
            if let Some(s) = schedules.iter_mut().find(|s| s.id == sched.id) {
                *s = advanced;
            }
            if let Err(e) = save_schedules(&state.user_data_dir, &schedules) {
                audit(
                    &state.user_data_dir,
                    AuditEvent::ScheduleRunFailed,
                    &json!({ "scheduleId": sched.id, "error": e.to_string() }),
                );
                continue;
            }
        }
        let steps = build_schedule_steps(&sched);
        match run_full_scan_blocking(
            app,
            &state,
            &sched.target,
            &steps,
            ApprovalMode::Preapproved {
                schedule_id: sched.id.clone(),
                schedule_name: Some(sched.name.clone()),
            },
        ) {
            Ok(result) => {
                // Notifikasi OS (T8): run terjadwal dari ticker —
                // jalur yang sama seperti run_schedule_now.
                notify_scan_completed(
                    app,
                    &state,
                    &result.target,
                    &result.analysis.findings,
                    true,
                    Some(&sched.name),
                );
                audit(
                    &state.user_data_dir,
                    AuditEvent::ScheduleRan,
                    &json!({ "scheduleId": sched.id, "target": sched.target, "findings": result.analysis.findings.len() }),
                );
            }
            Err(e) => {
                audit(
                    &state.user_data_dir,
                    AuditEvent::ScheduleRunFailed,
                    &json!({ "scheduleId": sched.id, "target": sched.target, "error": e.to_string() }),
                );
            }
        }
    }
}
