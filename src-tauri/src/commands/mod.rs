//! Command Tauri — Fase T3 (settings + KeyVault).
//!
//! Thin wrapper di atas `bountyswarm-core`: TIDAK ADA logika validasi
//! atau penyimpanan yang diduplikasi di sini. Semua aturan (provider
//! dikenal, panjang key, settings toleran, audit, redact) tinggal di
//! core; modul ini hanya menerjemahkan argumen JSON ↔ tipe core dan
//! memetakan error ke `CommandError` `{code, message, params?}`.
//!
//! Kode error memakai NAMA YANG SAMA dengan katalog Electron
//! (`src/i18n/errors.ts`) supaya bridge frontend bisa menerjemahkannya
//! dengan `errorMessage()` yang sudah ada. Untuk error yang tidak punya
//! kode di katalog (mis. kegagalan keychain), `code` memakai nama
//! `keyvault.*`/`settings.*` dan `message` membawa pesan yang bisa
//! dibaca — bridge memakai `message` apa adanya bila kodenya tidak
//! dikenal katalog.
//!
//! JANGAN klaim command ini teruji end-to-end: app crate tidak bisa
//! di-`cargo check` di sandbox (gdk-sys, batasan T1). Pembuktian hidup
//! butuh run Tauri sungguhan di mesin Bos (Windows).

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::settings::{default_settings, load_settings, AppSettings};
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Mutex;

pub mod keyvault;
pub mod settings;

/// State aplikasi yang dipegang Tauri (`tauri::State`).
///
/// - `user_data_dir`: direktori data aplikasi (Tauri `app_data_dir`,
///   setara `app.getPath('userData')` di Electron).
/// - `settings`: salinan AppSettings in-memory, seperti `appSettings`
///   module-level di `electron/main.ts`.
/// - `language`: bahasa aktif ('id' | 'en'), seperti `currentLang` di
///   Electron — diperbarui setiap `save_settings` berhasil.
pub struct AppState {
    pub user_data_dir: PathBuf,
    pub settings: Mutex<AppSettings>,
    pub language: Mutex<String>,
}

impl AppState {
    /// Muat settings dari disk; bila gagal (file rusak / tidak bisa
    /// dibaca), pakai default dan catat di audit — persis perilaku
    /// startup Electron (`main.ts`: load gagal → audit `error`
    /// `{event: 'settings.load_failed', ...}`, appSettings tetap default).
    pub fn new(user_data_dir: PathBuf) -> Self {
        let settings = match load_settings(&user_data_dir) {
            Ok(s) => s,
            Err(e) => {
                audit(
                    &user_data_dir,
                    AuditEvent::Error,
                    &json!({ "event": "settings.load_failed", "error": e.to_string() }),
                );
                default_settings()
            }
        };
        let language = settings.language.clone();
        Self {
            user_data_dir,
            settings: Mutex::new(settings),
            language: Mutex::new(language),
        }
    }
}

/// Error command yang bisa di-serialize ke frontend.
///
/// `code` = nama kode katalog Electron bila ada (mis. `provider.unknown`,
/// `settings.invalidJson`); `message` = pesan yang bisa dibaca (dipakai
/// bridge bila kode tidak dikenal katalog); `params` = params `{...}`
/// untuk interpolasi `errorMessage()` (mis. `{detail}` untuk
/// `settings.unreadable`).
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<serde_json::Value>,
}

impl CommandError {
    /// Error dengan kode katalog Electron + pesan yang bisa dibaca.
    pub fn coded(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: None,
        }
    }

    /// Seperti `coded`, ditambah params untuk interpolasi.
    pub fn coded_params(code: &str, message: impl Into<String>, params: serde_json::Value) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: Some(params),
        }
    }

    /// Error tanpa kode katalog: `code` memakai nama `keyvault.*` /
    /// `settings.*`, pesan apa adanya. Bridge menampilkan `message`.
    pub fn raw(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: None,
        }
    }
}

/// Ambil kunci Mutex tanpa panic bila mutex pernah ter-poison
/// (tidak mungkin terjadi di sini — lock hanya dipegang sebentar —
/// tapi command tidak boleh crash karena itu).
pub fn lock_or_recover<'a, T>(m: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
