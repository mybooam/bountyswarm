//! Command pembaruan aplikasi — port handler
//! `bounty:get-update-state`, `bounty:check-for-updates`,
//! `bounty:download-update`, `bounty:install-update` dari
//! `electron/main.ts` (Fase T8).
//!
//! Semantik Boss-first dipertahankan: tidak auto-download, tidak
//! auto-install; guard `update.nothingToDownload` (status bukan
//! 'available') / `update.nothingDownloaded` (status bukan
//! 'downloaded'); install → audit `update.installed` lalu
//! `Update::install` (plugin; di Windows keluar dari aplikasi
//! setelah installer jalan, di macOS/Linux perlu relaunch).
//! Setiap perubahan status di-emit sebagai event
//! `bounty:update-status` dengan payload `UpdateState` yang sama
//! seperti Electron (reducer `applyUpdateEvent` tetap tinggal di
//! TS — command Rust memegang state dan meng-emit bentuk yang
//! sama).
//!
//! Batasan arsitektur (lihat README § T8): updater Tauri butuh
//! update yang DITANDATANGANI (minisign) + file updater JSON di
//! release — release v0.1.0 TIDAK punya keduanya, jadi cek update
//! live TIDAK AKAN bekerja sampai pipeline rilis diubah. JANGAN
//! klaim update live teruji.
//!
//! Command-command ini BELUM teruji compile/run (app crate tidak
//! bisa cargo check di sandbox, batasan T1) — verifikasi di sini
//! hanya struktural (rustfmt + verify script + kontrak nama
//! dengan bridge).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use super::keyvault::OkResponse;
use super::{lock_or_recover, now_millis, AppState, CommandError};

/// Status pembaruan — port `UpdateState` di
/// `src/updates/updateState.ts` (field + nama JSON sama persis).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub status: String,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub last_checked_at: Option<i64>,
}

impl UpdateState {
    /// Status awal — 'idle', belum pernah memeriksa.
    pub fn initial(current_version: String) -> Self {
        UpdateState {
            status: "idle".to_string(),
            current_version,
            available_version: None,
            percent: None,
            error: None,
            last_checked_at: None,
        }
    }
}

/// Event status pembaruan untuk frontend — nama event sama dengan
/// yang dipakai `TauriEvents` untuk event pipeline T7.
pub const UPDATE_STATUS_EVENT: &str = "bounty:update-status";

/// Ubah state + emit ke frontend, kembalikan salinan baru.
fn set_update_state(
    state: &Arc<AppState>,
    app: &AppHandle,
    update: impl FnOnce(&mut UpdateState),
) -> UpdateState {
    let out = {
        let mut s = lock_or_recover(&state.update_state);
        update(&mut s);
        s.clone()
    };
    let _ = app.emit(UPDATE_STATUS_EVENT, &out);
    out
}

/// Status pembaruan aplikasi saat ini.
#[tauri::command]
pub fn get_update_state(state: State<'_, Arc<AppState>>) -> UpdateState {
    lock_or_recover(&state.update_state).clone()
}

/// Periksa pembaruan — selalu mengembalikan state (gagal cek →
/// status 'error', seperti Electron yang menelan throw dari
/// `checkForUpdates` dan mengembalikan state). Async command Tauri
/// yang input-nya mengandung referensi (`State`) WAJIB mengembalikan
/// `Result` (E0277) — jadi dibungkus `Ok(...)` di semua jalur.
#[tauri::command]
pub async fn check_for_updates(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<UpdateState, CommandError> {
    let state = state.inner().clone();
    let current_version = app.package_info().version.to_string();
    set_update_state(&state, &app, |s| {
        s.status = "checking".to_string();
        s.current_version = current_version.clone();
        s.error = None;
    });
    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            let msg = format!("Updater tidak tersedia: {e}");
            audit(
                &state.user_data_dir,
                AuditEvent::UpdateCheckFailed,
                &json!({ "error": msg }),
            );
            return Ok(set_update_state(&state, &app, |s| {
                s.status = "error".to_string();
                s.error = Some(msg);
                s.last_checked_at = Some(now_millis());
            }));
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            *lock_or_recover(&state.pending_update) = Some(update);
            audit(
                &state.user_data_dir,
                AuditEvent::UpdateAvailable,
                &json!({ "version": version }),
            );
            Ok(set_update_state(&state, &app, |s| {
                s.status = "available".to_string();
                s.available_version = Some(version);
                s.last_checked_at = Some(now_millis());
            }))
        }
        Ok(None) => Ok(set_update_state(&state, &app, |s| {
            s.status = "up-to-date".to_string();
            s.available_version = None;
            s.last_checked_at = Some(now_millis());
        })),
        Err(e) => {
            let msg = e.to_string();
            audit(
                &state.user_data_dir,
                AuditEvent::UpdateCheckFailed,
                &json!({ "error": msg }),
            );
            Ok(set_update_state(&state, &app, |s| {
                s.status = "error".to_string();
                s.error = Some(msg);
                s.last_checked_at = Some(now_millis());
            }))
        }
    }
}

/// Unduh pembaruan — guard: status harus 'available' + ada update
/// yang tertunda (persis `update.nothingToDownload` Electron).
/// Progres di-emit lewat event yang sama (status 'downloading',
/// `percent` 0–100).
#[tauri::command]
pub async fn download_update(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<UpdateState, CommandError> {
    let state = state.inner().clone();
    let pending: Option<Update> = lock_or_recover(&state.pending_update).clone();
    let status = lock_or_recover(&state.update_state).status.clone();
    let Some(update) = pending.filter(|_| status == "available") else {
        return Err(CommandError::coded(
            "update.nothingToDownload",
            "Tidak ada pembaruan yang bisa diunduh.",
        ));
    };
    let version = update.version.clone();
    set_update_state(&state, &app, |s| {
        s.status = "downloading".to_string();
        s.percent = Some(0);
        s.error = None;
    });
    // Progres: kumulatif byte yang sudah diterima; persen dihitung
    // dari Content-Length bila server mengirimnya.
    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_cb = Arc::clone(&downloaded);
    let app_cb = app.clone();
    let state_cb = state.clone();
    let bytes = update
        .download(
            move |chunk_len, total| {
                let got =
                    downloaded_cb.fetch_add(chunk_len as u64, Ordering::SeqCst) + chunk_len as u64;
                if let Some(total) = total.filter(|t| *t > 0) {
                    let percent = ((got as f64 / total as f64) * 100.0).round() as u32;
                    let percent = percent.min(100);
                    set_update_state(&state_cb, &app_cb, |s| {
                        s.status = "downloading".to_string();
                        s.percent = Some(percent);
                    });
                }
            },
            || {},
        )
        .await;
    match bytes {
        Ok(b) => {
            *lock_or_recover(&state.downloaded_update_bytes) = Some(b);
            audit(
                &state.user_data_dir,
                AuditEvent::UpdateDownloaded,
                &json!({ "version": version }),
            );
            Ok(set_update_state(&state, &app, |s| {
                s.status = "downloaded".to_string();
                s.percent = Some(100);
            }))
        }
        Err(e) => {
            let msg = e.to_string();
            audit(
                &state.user_data_dir,
                AuditEvent::Error,
                &json!({ "event": "update.download_failed", "error": msg }),
            );
            Ok(set_update_state(&state, &app, |s| {
                s.status = "error".to_string();
                s.error = Some(msg);
                s.last_checked_at = Some(now_millis());
            }))
        }
    }
}

/// Instal pembaruan — guard: status harus 'downloaded' + paket
/// sudah terunduh (persis `update.nothingDownloaded` Electron).
/// Audit `update.installed` DULU, baru `Update::install` (di
/// Windows fungsi ini keluar dari aplikasi setelah installer
/// jalan — balasan `{ok: true}` mungkin tidak pernah sampai ke
/// frontend, sama seperti `quitAndInstall` Electron).
#[tauri::command]
pub fn install_update(state: State<'_, Arc<AppState>>) -> Result<OkResponse, CommandError> {
    let state = state.inner().clone();
    let status = lock_or_recover(&state.update_state).status.clone();
    let pending: Option<Update> = lock_or_recover(&state.pending_update).clone();
    let bytes: Option<Vec<u8>> = lock_or_recover(&state.downloaded_update_bytes).clone();
    let (Some(update), Some(bytes)) = (pending, bytes) else {
        return Err(CommandError::coded(
            "update.nothingDownloaded",
            "Tidak ada pembaruan yang sudah diunduh.",
        ));
    };
    if status != "downloaded" {
        return Err(CommandError::coded(
            "update.nothingDownloaded",
            "Tidak ada pembaruan yang sudah diunduh.",
        ));
    }
    let version = lock_or_recover(&state.update_state)
        .available_version
        .clone()
        .unwrap_or_else(|| "?".to_string());
    audit(
        &state.user_data_dir,
        AuditEvent::UpdateInstalled,
        &json!({ "version": version }),
    );
    // Verifikasi tanda tangan (minisign) dilakukan plugin di sini;
    // paket yang tidak cocok dengan pubkey tidak pernah dipasang.
    update.install(&bytes).map_err(|e| {
        CommandError::raw(
            "update.installFailed",
            format!("Instal pembaruan gagal: {e}"),
        )
    })?;
    Ok(OkResponse { ok: true })
}
