//! Command KeyVault — port `bounty:save-api-key`,
//! `bounty:delete-api-key`, `bounty:get-api-key-status` dari
//! `electron/main.ts` (Fase 1/5).
//!
//! Urutan validasi dipertahankan persis seperti Electron: provider
//! dulu (`provider.unknown`), baru tipe apiKey (`apikey.notString`).
//! Frontend TIDAK PERNAH menerima key material — hanya status
//! `configured` (daftar provider), seperti di Electron.

use super::{AppState, CommandError};
use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::keyvault::{
    encryption_available, is_supported_provider, KeyVault, KeyVaultError, KeyringStore,
};
use serde::Serialize;
use serde_json::json;
use std::sync::Arc;
use tauri::State;

/// `{ok: true}` — bentuk yang sama dengan handler Electron.
#[derive(Debug, Serialize)]
pub struct OkResponse {
    pub ok: bool,
}

/// `{configured, encryptionAvailable}` — bentuk yang sama dengan
/// handler Electron, kecuali `encryptionAvailable` di sini JUJUR:
/// hasil probe keychain OS (bukan `true` yang di-hardcode seperti
/// di Electron).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub configured: Vec<String>,
    pub encryption_available: bool,
}

fn provider_arg(value: &serde_json::Value) -> Result<&str, CommandError> {
    match value.as_str() {
        Some(p) if is_supported_provider(p) => Ok(p),
        _ => Err(CommandError::coded("provider.unknown", "Unknown provider.")),
    }
}

fn map_keyvault_error(e: KeyVaultError) -> CommandError {
    match e {
        KeyVaultError::UnsupportedProvider(_) => {
            CommandError::coded("provider.unknown", "Unknown provider.")
        }
        KeyVaultError::InvalidKeyLength => CommandError::raw(
            "keyvault.invalidKeyLength",
            "API key looks invalid (length 8–512 expected).",
        ),
        KeyVaultError::BackendUnavailable(msg) => {
            CommandError::raw("keyvault.backendUnavailable", msg)
        }
        KeyVaultError::MetadataIo(e) => CommandError::raw(
            "keyvault.metadataIo",
            format!("Key metadata could not be read or written: {e}"),
        ),
    }
}

/// Simpan API key. Argumen diterima sebagai `serde_json::Value` supaya
/// validasi tipe bisa menghasilkan kode `apikey.notString` (bila
/// dideklarasi `String`, Tauri menolak argumen non-string sebelum
/// fungsi jalan dan kodenya hilang — Electron melempar
/// `apikey.notString` untuk kasus itu).
#[tauri::command]
pub fn save_api_key(
    state: State<'_, Arc<AppState>>,
    provider: serde_json::Value,
    api_key: serde_json::Value,
) -> Result<OkResponse, CommandError> {
    let provider = provider_arg(&provider)?;
    let api_key = match api_key.as_str() {
        Some(s) => s,
        None => {
            return Err(CommandError::coded(
                "apikey.notString",
                "API key must be a string.",
            ))
        }
    };
    let user_data_dir = state.user_data_dir.clone();
    let vault = KeyVault::with_keyring(&user_data_dir);
    match vault.save_api_key(provider, api_key) {
        Ok(()) => {
            audit(
                &user_data_dir,
                AuditEvent::KeySaved,
                &json!({ "provider": provider }),
            );
            Ok(OkResponse { ok: true })
        }
        Err(e) => {
            audit(
                &user_data_dir,
                AuditEvent::KeySaveFailed,
                &json!({ "provider": provider, "error": e.to_string() }),
            );
            Err(map_keyvault_error(e))
        }
    }
}

/// Hapus API key. Provider tak dikenal → `provider.unknown`.
/// Audit hanya bila berhasil (persis Electron).
#[tauri::command]
pub fn delete_api_key(
    state: State<'_, Arc<AppState>>,
    provider: serde_json::Value,
) -> Result<OkResponse, CommandError> {
    let provider = provider_arg(&provider)?;
    let user_data_dir = state.user_data_dir.clone();
    let vault = KeyVault::with_keyring(&user_data_dir);
    vault.delete_api_key(provider).map_err(map_keyvault_error)?;
    audit(
        &user_data_dir,
        AuditEvent::KeyDeleted,
        &json!({ "provider": provider }),
    );
    Ok(OkResponse { ok: true })
}

/// Status key: provider terkonfigurasi + apakah backend keychain OS
/// tersedia. `encryption_available` adalah hasil probe read-only ke
/// keychain (`encryption_available()` di core) — TIDAK di-hardcode
/// `true` seperti handler Electron.
#[tauri::command]
pub fn get_api_key_status(state: State<'_, Arc<AppState>>) -> ApiKeyStatus {
    let vault = KeyVault::with_keyring(&state.user_data_dir);
    let configured = vault
        .list_configured_providers()
        .into_iter()
        .map(|p| p.to_string())
        .collect();
    ApiKeyStatus {
        configured,
        encryption_available: encryption_available(&KeyringStore),
    }
}
