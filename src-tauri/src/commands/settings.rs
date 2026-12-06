//! Command settings — port `bounty:get-settings` dan
//! `bounty:save-settings` dari `electron/main.ts` (Fase 9).
//!
//! `get_settings` mengembalikan salinan settings in-memory (persis
//! Electron yang mengembalikan salinan `appSettings` module-level).
//! `save_settings` memvalidasi secara toleran + menyimpan lewat core,
//! lalu memperbarui state in-memory + bahasa aktif, dan mengaudit
//! `settings.saved {notificationsEnabled}` — persis Electron.

use super::{lock_or_recover, AppState, CommandError};
use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::settings::{save_settings as core_save_settings, AppSettings, SettingsError};
use serde::Serialize;
use serde_json::json;
use std::sync::Arc;
use tauri::State;

/// `{ok: true, settings}` — bentuk yang sama dengan handler Electron.
#[derive(Debug, Serialize)]
pub struct SaveSettingsResponse {
    pub ok: bool,
    pub settings: AppSettings,
}

/// Dipakai juga `files_cmds` (impor backup/tema menyimpan settings).
pub(crate) fn map_settings_error(e: SettingsError) -> CommandError {
    match e {
        SettingsError::Unreadable(detail) => CommandError::coded_params(
            "settings.unreadable",
            format!("Settings could not be read: {detail}"),
            json!({ "detail": detail }),
        ),
        SettingsError::InvalidJson => CommandError::coded(
            "settings.invalidJson",
            "Settings are corrupt (not valid JSON).",
        ),
        SettingsError::SaveFailed(e) => CommandError::raw(
            "settings.saveFailed",
            format!("Settings could not be saved: {e}"),
        ),
    }
}

/// Salinan settings saat ini (in-memory).
#[tauri::command]
pub fn get_settings(state: State<'_, Arc<AppState>>) -> AppSettings {
    lock_or_recover(&state.settings).clone()
}

/// Validasi toleran + simpan ke settings.json, perbarui state
/// in-memory + bahasa aktif, audit `settings.saved`.
/// Argumen `input` diterima sebagai JSON apa adanya (persis Electron
/// yang menerima `unknown` lalu memvalidasi per-field di core).
#[tauri::command]
pub fn save_settings(
    state: State<'_, Arc<AppState>>,
    input: serde_json::Value,
) -> Result<SaveSettingsResponse, CommandError> {
    let user_data_dir = state.user_data_dir.clone();
    let settings = core_save_settings(&user_data_dir, &input).map_err(map_settings_error)?;
    *lock_or_recover(&state.language) = settings.language.clone();
    *lock_or_recover(&state.settings) = settings.clone();
    audit(
        &user_data_dir,
        AuditEvent::SettingsSaved,
        &json!({ "notificationsEnabled": settings.notifications_enabled }),
    );
    Ok(SaveSettingsResponse { ok: true, settings })
}
