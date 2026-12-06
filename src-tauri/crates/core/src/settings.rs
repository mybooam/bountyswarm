//! Pengaturan aplikasi — port setia `electron/settingsStore.ts`.
//!
//! File: `<userData>/settings.json`, mode 0600 di Unix.
//! Semantik toleran dipertahankan: file hilang → default; JSON rusak →
//! error; tiap field tak valid → fallback ke default per-field.
//! Input `load`/`save` dibaca lewat `serde_json::Value` lalu divalidasi
//! per-field, persis seperti TS (bukan derive-Deserialize langsung,
//! supaya field tak dikenal tidak menggagalkan seluruh file).

use crate::validators::{
    default_accent, is_language_str, validate_accent, validate_font_size,
    validate_high_contrast, validate_panel_themes, AccentChoice, FontSizeChoice,
    HighContrastChoice, PanelTheme,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use thiserror::Error;

/// Pilihan tema tampilan: 'system' | 'dark' | 'light'.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeChoice {
    System,
    Dark,
    Light,
}

/// Pengaturan aplikasi. Nama field JSON sama persis dengan TS
/// (camelCase) berkat `rename_all = "camelCase"`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub notifications_enabled: bool,
    pub theme: ThemeChoice,
    pub focus_mode: bool,
    pub updates_enabled: bool,
    pub panel_themes: BTreeMap<String, PanelTheme>,
    /// Bahasa UI: 'id' | 'en'.
    pub language: String,
    pub accent: AccentChoice,
    pub high_contrast: HighContrastChoice,
    pub font_size: FontSizeChoice,
}

/// Default persis `DEFAULT_SETTINGS` di TS.
pub fn default_settings() -> AppSettings {
    AppSettings {
        notifications_enabled: true,
        theme: ThemeChoice::System,
        focus_mode: false,
        updates_enabled: true,
        panel_themes: BTreeMap::new(),
        language: "id".to_string(),
        accent: default_accent(),
        high_contrast: HighContrastChoice::Auto,
        font_size: FontSizeChoice::Medium,
    }
}

pub const SETTINGS_FILENAME: &str = "settings.json";

pub fn settings_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join(SETTINGS_FILENAME)
}

#[derive(Debug, Error)]
pub enum SettingsError {
    /// File tidak bisa dibaca (selain "tidak ada") — pesan ID sama dengan
    /// kode `settings.unreadable` di `src/i18n/errors.ts`.
    #[error("Pengaturan tidak bisa dibaca: {0}")]
    Unreadable(String),
    /// Bukan JSON yang valid — kode `settings.invalidJson`.
    #[error("Pengaturan rusak (bukan JSON yang valid).")]
    InvalidJson,
    /// Gagal menyimpan (I/O).
    #[error("Pengaturan tidak bisa disimpan: {0}")]
    SaveFailed(#[from] io::Error),
}

/// Validasi satu nilai JSON menjadi `AppSettings` lengkap.
/// Bukan objek (null, string, array, angka) → semua default,
/// sama seperti TS yang memperlakukan input non-objek sebagai `{}`.
pub fn validate_settings(input: &serde_json::Value) -> AppSettings {
    let defaults = default_settings();
    let obj = input.as_object();
    let get = |key: &str| obj.and_then(|o| o.get(key));
    AppSettings {
        notifications_enabled: get("notificationsEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(defaults.notifications_enabled),
        theme: match get("theme").and_then(|v| v.as_str()) {
            Some("system") => ThemeChoice::System,
            Some("dark") => ThemeChoice::Dark,
            Some("light") => ThemeChoice::Light,
            _ => defaults.theme,
        },
        focus_mode: get("focusMode")
            .and_then(|v| v.as_bool())
            .unwrap_or(defaults.focus_mode),
        updates_enabled: get("updatesEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(defaults.updates_enabled),
        panel_themes: validate_panel_themes(
            get("panelThemes").unwrap_or(&serde_json::Value::Null),
        ),
        language: match get("language").and_then(|v| v.as_str()) {
            Some(lang) if is_language_str(lang) => lang.to_string(),
            _ => defaults.language,
        },
        accent: validate_accent(get("accent").unwrap_or(&serde_json::Value::Null)),
        high_contrast: validate_high_contrast(
            get("highContrast").unwrap_or(&serde_json::Value::Null),
        ),
        font_size: validate_font_size(get("fontSize").unwrap_or(&serde_json::Value::Null)),
    }
}

/// Muat pengaturan. File hilang → default; JSON rusak → `InvalidJson`;
/// error baca lain → `Unreadable`.
pub fn load_settings(user_data_dir: &Path) -> Result<AppSettings, SettingsError> {
    let path = settings_path(user_data_dir);
    let raw = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(default_settings()),
        Err(e) => return Err(SettingsError::Unreadable(e.to_string())),
    };
    let text = String::from_utf8(raw).map_err(|_| SettingsError::InvalidJson)?;
    let parsed: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| SettingsError::InvalidJson)?;
    Ok(validate_settings(&parsed))
}

/// Simpan pengaturan: input divalidasi dulu (field tak valid → default),
/// lalu ditulis sebagai JSON rapi + newline, mode 0600 di Unix.
/// Mengembalikan pengaturan yang tersimpan (sudah tervalidasi).
pub fn save_settings(
    user_data_dir: &Path,
    input: &serde_json::Value,
) -> Result<AppSettings, SettingsError> {
    let settings = validate_settings(input);
    fs::create_dir_all(user_data_dir)?;
    let path = settings_path(user_data_dir);
    let text = serde_json::to_string_pretty(&settings)
        .map_err(|e| SettingsError::SaveFailed(io::Error::other(e)))?;
    fs::write(&path, format!("{text}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Seperti TS: chmod 0600 setelah tulis; gagal chmod diabaikan.
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// Direktori userData sementara yang unik per test.
    fn temp_user_data() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-core-settings-test-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn full_settings_json() -> serde_json::Value {
        json!({
            "notificationsEnabled": false,
            "theme": "dark",
            "focusMode": true,
            "updatesEnabled": false,
            "panelThemes": { "dashboard": "dark", "stats": "light" },
            "language": "en",
            "accent": { "kind": "custom", "hex": "#123456" },
            "highContrast": "on",
            "fontSize": "large"
        })
    }

    #[test]
    fn load_missing_file_returns_defaults() {
        let dir = temp_user_data();
        assert_eq!(load_settings(&dir).unwrap(), default_settings());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn roundtrip_preserves_all_fields() {
        let dir = temp_user_data();
        let input = full_settings_json();
        let saved = save_settings(&dir, &input).unwrap();
        let loaded = load_settings(&dir).unwrap();
        assert_eq!(saved, loaded);
        assert!(!loaded.notifications_enabled);
        assert_eq!(loaded.theme, ThemeChoice::Dark);
        assert!(loaded.focus_mode);
        assert!(!loaded.updates_enabled);
        assert_eq!(loaded.panel_themes.get("dashboard"), Some(&PanelTheme::Dark));
        assert_eq!(loaded.language, "en");
        assert_eq!(
            loaded.accent,
            AccentChoice::Custom { hex: "#123456".to_string() }
        );
        assert_eq!(loaded.high_contrast, HighContrastChoice::On);
        assert_eq!(loaded.font_size, FontSizeChoice::Large);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_invalid_json_errors() {
        let dir = temp_user_data();
        fs::write(settings_path(&dir), "{ bukan json").unwrap();
        assert!(matches!(load_settings(&dir), Err(SettingsError::InvalidJson)));
        // Bukan UTF-8 yang valid juga dianggap JSON rusak.
        fs::write(settings_path(&dir), vec![0xff, 0xfe, 0xfd]).unwrap();
        assert!(matches!(load_settings(&dir), Err(SettingsError::InvalidJson)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_unreadable_non_enoent_errors() {
        // userData adalah file, bukan direktori → baca gagal (bukan ENOENT).
        let dir = temp_user_data();
        let file_as_dir = dir.join("bukan-direktori");
        fs::write(&file_as_dir, "x").unwrap();
        assert!(matches!(
            load_settings(&file_as_dir),
            Err(SettingsError::Unreadable(_))
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_non_object_json_returns_defaults() {
        let dir = temp_user_data();
        for raw in ["[]", "\"hello\"", "42", "null"] {
            fs::write(settings_path(&dir), raw).unwrap();
            assert_eq!(load_settings(&dir).unwrap(), default_settings(), "input {raw}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_fields_fall_back_to_defaults_per_field() {
        let dir = temp_user_data();
        let loaded = save_settings(
            &dir,
            &json!({
                "notificationsEnabled": "yes",
                "theme": "neon",
                "focusMode": 1,
                "updatesEnabled": null,
                "panelThemes": { "nope": "dark", "dashboard": "weird" },
                "language": "fr",
                "accent": { "kind": "preset", "preset": "pink" },
                "highContrast": 42,
                "fontSize": "huge"
            }),
        )
        .unwrap();
        let d = default_settings();
        assert_eq!(loaded.notifications_enabled, d.notifications_enabled);
        assert_eq!(loaded.theme, d.theme);
        assert_eq!(loaded.focus_mode, d.focus_mode);
        assert_eq!(loaded.updates_enabled, d.updates_enabled);
        assert!(loaded.panel_themes.is_empty());
        assert_eq!(loaded.language, d.language);
        assert_eq!(loaded.accent, d.accent);
        assert_eq!(loaded.high_contrast, d.high_contrast);
        assert_eq!(loaded.font_size, d.font_size);
        // File yang tertulis juga sudah tervalidasi.
        assert_eq!(load_settings(&dir).unwrap(), loaded);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn high_contrast_boolean_legacy_is_migrated_on_load() {
        let dir = temp_user_data();
        fs::write(settings_path(&dir), r#"{"highContrast": true}"#).unwrap();
        assert_eq!(load_settings(&dir).unwrap().high_contrast, HighContrastChoice::On);
        fs::write(settings_path(&dir), r#"{"highContrast": false}"#).unwrap();
        assert_eq!(
            load_settings(&dir).unwrap().high_contrast,
            HighContrastChoice::Auto
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_creates_missing_parent_dir() {
        let dir = temp_user_data();
        let nested = dir.join("a").join("b");
        let saved = save_settings(&nested, &json!({})).unwrap();
        assert_eq!(saved, default_settings());
        assert!(settings_path(&nested).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn save_writes_mode_0600() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_user_data();
        save_settings(&dir, &json!({})).unwrap();
        let mode = fs::metadata(settings_path(&dir)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "mode settings.json: {mode:o}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_serialize_to_the_same_json_shape_as_ts() {
        let s = default_settings();
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["notificationsEnabled"], json!(true));
        assert_eq!(v["theme"], json!("system"));
        assert_eq!(v["focusMode"], json!(false));
        assert_eq!(v["updatesEnabled"], json!(true));
        assert_eq!(v["panelThemes"], json!({}));
        assert_eq!(v["language"], json!("id"));
        assert_eq!(v["accent"], json!({"kind": "preset", "preset": "blue"}));
        assert_eq!(v["highContrast"], json!("auto"));
        assert_eq!(v["fontSize"], json!("medium"));
    }
}
