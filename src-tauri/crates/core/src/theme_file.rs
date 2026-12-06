//! File tema — port setia `src/theme/themeFile.ts`.
//!
//! Satu file JSON untuk berbagi kombinasi tampilan antar mesin:
//! tema global + aksen + tema per-panel. Bahasa SENGAJA tidak ikut
//! (bukan visual). File tidak pernah berisi API key, scope, riwayat,
//! atau jadwal — hanya tampilan.
//!
//! Impor bersifat atomic seperti restore backup: seluruh isi
//! divalidasi dulu; bila ada yang tidak valid, tidak ada yang
//! ditulis. Field yang hilang mendapat default agar file lama tetap
//! bisa dibaca; nilai yang ADA tapi tidak valid menolak file.
//!
//! Perbedaan yang didokumentasikan vs TS:
//! - `validate_theme_file` mengembalikan `Vec<String>` berisi KODE
//!   error (bukan pesan terjemahan); terjemahan dilakukan lapisan atas.
//! - `theme_filename` menerima `DateTime<Local>`; tanggal yang dipakai
//!   adalah tanggal UTC (TS memakai `toISOString().slice(0, 10)`).

use crate::audit::now_iso;
use crate::settings::{AppSettings, ThemeChoice};
use crate::validators::{
    default_accent, is_valid_hex, validate_accent, validate_font_size, validate_high_contrast,
    validate_panel_themes, AccentChoice, FontSizeChoice, HighContrastChoice, PanelTheme, PresetId,
    ACCENT_PRESETS,
};
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const THEME_FILE_VERSION: u32 = 1;

/// Tiga (lima) field tampilan yang dibawa file tema.
/// `high_contrast`/`font_size` selalu terisi setelah validasi
/// (hilang → default), sama seperti `DEFAULT_THEME_SETTINGS` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeSettings {
    pub theme: ThemeChoice,
    pub accent: AccentChoice,
    pub panel_themes: BTreeMap<String, PanelTheme>,
    pub high_contrast: HighContrastChoice,
    pub font_size: FontSizeChoice,
}

/// Default tema — port `DEFAULT_THEME_SETTINGS` di TS.
pub fn default_theme_settings() -> ThemeSettings {
    ThemeSettings {
        theme: ThemeChoice::System,
        accent: default_accent(),
        panel_themes: BTreeMap::new(),
        high_contrast: HighContrastChoice::Auto,
        font_size: FontSizeChoice::Medium,
    }
}

/// File tema utuh — port `ThemeFile` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeFile {
    pub app: String,
    pub kind: String,
    pub version: u32,
    pub exported_at: String,
    pub theme: ThemeSettings,
}

/// Bangun file tema dari pengaturan aktif.
pub fn build_theme_file(settings: &AppSettings) -> ThemeFile {
    ThemeFile {
        app: "BountySwarm".to_string(),
        kind: "theme".to_string(),
        version: THEME_FILE_VERSION,
        exported_at: now_iso(),
        theme: ThemeSettings {
            theme: settings.theme,
            accent: settings.accent.clone(),
            panel_themes: settings.panel_themes.clone(),
            high_contrast: settings.high_contrast,
            font_size: settings.font_size,
        },
    }
}

/// Bentuk aksen valid secara ketat: `validate_accent` sendiri tidak
/// pernah gagal (mengembalikan default), jadi bentuknya diperiksa
/// di sini sebelum dipakai — sama seperti TS.
fn is_valid_accent_choice(input: &serde_json::Value) -> bool {
    let Some(obj) = input.as_object() else {
        return false;
    };
    match obj.get("kind").and_then(|v| v.as_str()) {
        Some("preset") => {
            let preset = obj.get("preset").and_then(|v| v.as_str());
            match preset {
                Some(p) => ACCENT_PRESETS
                    .iter()
                    .any(|(id, _, _)| preset_id_str(*id) == p),
                None => false,
            }
        }
        Some("custom") => obj
            .get("hex")
            .and_then(|v| v.as_str())
            .is_some_and(is_valid_hex),
        _ => false,
    }
}

fn preset_id_str(id: PresetId) -> &'static str {
    match id {
        PresetId::Blue => "blue",
        PresetId::Green => "green",
        PresetId::Purple => "purple",
        PresetId::Orange => "orange",
        PresetId::Red => "red",
        PresetId::Teal => "teal",
    }
}

/// Bentuk panelThemes valid secara ketat: tidak ada panel/nilai yang
/// dibuang `validate_panel_themes` — sama seperti TS.
fn is_valid_panel_themes(input: &serde_json::Value) -> bool {
    let Some(obj) = input.as_object() else {
        return false;
    };
    let cleaned = validate_panel_themes(input);
    cleaned.len() == obj.len()
}

/// Validasi file tema. Mengembalikan tema yang sudah divalidasi
/// (field hilang → default), atau daftar KODE error.
/// Tidak pernah panic.
pub fn validate_theme_file(input: &serde_json::Value) -> Result<ThemeSettings, Vec<String>> {
    let mut errors: Vec<String> = Vec::new();
    let obj = match input.as_object() {
        Some(o) => o,
        None => return Err(vec!["theme.notObject".to_string()]),
    };
    if obj.get("app").and_then(|v| v.as_str()) != Some("BountySwarm") {
        errors.push("theme.wrongApp".to_string());
    }
    if obj.get("kind").and_then(|v| v.as_str()) != Some("theme") {
        errors.push("theme.wrongKind".to_string());
    }
    if obj.get("version").and_then(|v| v.as_u64()) != Some(THEME_FILE_VERSION as u64) {
        errors.push("theme.unsupportedVersion".to_string());
    }
    match obj.get("exportedAt").and_then(|v| v.as_str()) {
        Some(s) if !s.trim().is_empty() => {}
        _ => errors.push("theme.invalidExportedAt".to_string()),
    }
    let mut theme = default_theme_settings();
    match obj.get("theme") {
        None => {}
        Some(raw_value) => {
            let Some(raw) = raw_value.as_object() else {
                errors.push("theme.invalidTheme".to_string());
                return Err(errors);
            };
            match raw.get("theme").and_then(|v| v.as_str()) {
                None => theme.theme = ThemeChoice::System,
                Some("system") => theme.theme = ThemeChoice::System,
                Some("dark") => theme.theme = ThemeChoice::Dark,
                Some("light") => theme.theme = ThemeChoice::Light,
                Some(_) => errors.push("theme.invalidTheme".to_string()),
            }
            match raw.get("accent") {
                None => theme.accent = default_accent(),
                Some(v) if is_valid_accent_choice(v) => theme.accent = validate_accent(v),
                Some(_) => errors.push("theme.invalidAccent".to_string()),
            }
            match raw.get("panelThemes") {
                None => theme.panel_themes = BTreeMap::new(),
                Some(v) if is_valid_panel_themes(v) => {
                    theme.panel_themes = validate_panel_themes(v);
                }
                Some(_) => errors.push("theme.invalidPanelThemes".to_string()),
            }
            match raw.get("highContrast") {
                None => theme.high_contrast = HighContrastChoice::Auto,
                Some(v)
                    if v.is_boolean()
                        || v.as_str()
                            .is_some_and(|s| matches!(s, "auto" | "on" | "off")) =>
                {
                    theme.high_contrast = validate_high_contrast(v);
                }
                Some(_) => errors.push("theme.invalidHighContrast".to_string()),
            }
            match raw.get("fontSize") {
                None => theme.font_size = FontSizeChoice::Medium,
                Some(v)
                    if v.as_str()
                        .is_some_and(|s| matches!(s, "small" | "medium" | "large" | "xlarge")) =>
                {
                    theme.font_size = validate_font_size(v);
                }
                Some(_) => errors.push("theme.invalidFontSize".to_string()),
            }
        }
    }
    if errors.is_empty() {
        Ok(theme)
    } else {
        Err(errors)
    }
}

/// Nama file ekspor, mis. bountyswarm-theme-2026-12-06.json.
/// Tanggal UTC (TS: `toISOString().slice(0, 10)`).
pub fn theme_filename(now: DateTime<Local>) -> String {
    format!(
        "bountyswarm-theme-{}.json",
        now.with_timezone(&Utc).format("%Y-%m-%d")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::default_settings;
    use chrono::TimeZone;
    use serde_json::json;

    fn valid_theme_json() -> serde_json::Value {
        json!({
            "app": "BountySwarm",
            "kind": "theme",
            "version": 1,
            "exportedAt": "2026-12-06T10:00:00.000Z",
            "theme": {
                "theme": "dark",
                "accent": {"kind": "preset", "preset": "red"},
                "panelThemes": {"dashboard": "dark"},
                "highContrast": "on",
                "fontSize": "large"
            }
        })
    }

    #[test]
    fn build_theme_file_from_settings() {
        let settings = default_settings();
        let file = build_theme_file(&settings);
        assert_eq!(file.app, "BountySwarm");
        assert_eq!(file.kind, "theme");
        assert_eq!(file.version, THEME_FILE_VERSION);
        assert!(!file.exported_at.is_empty());
        assert!(file.exported_at.ends_with('Z'));
        assert_eq!(file.theme.theme, ThemeChoice::System);
        assert_eq!(file.theme.accent, default_accent());
        assert!(file.theme.panel_themes.is_empty());
        assert_eq!(file.theme.high_contrast, HighContrastChoice::Auto);
        assert_eq!(file.theme.font_size, FontSizeChoice::Medium);
    }

    #[test]
    fn validate_accepts_valid_theme_file() {
        let out = validate_theme_file(&valid_theme_json()).unwrap();
        assert_eq!(out.theme, ThemeChoice::Dark);
        assert_eq!(
            out.accent,
            AccentChoice::Preset {
                preset: PresetId::Red
            }
        );
        assert_eq!(out.panel_themes.get("dashboard"), Some(&PanelTheme::Dark));
        assert_eq!(out.high_contrast, HighContrastChoice::On);
        assert_eq!(out.font_size, FontSizeChoice::Large);
    }

    #[test]
    fn validate_missing_fields_get_defaults() {
        let mut j = valid_theme_json();
        j["theme"] = json!({});
        let out = validate_theme_file(&j).unwrap();
        assert_eq!(out, default_theme_settings());
        // Seluruh kunci theme hilang → default juga.
        let mut j = valid_theme_json();
        j.as_object_mut().unwrap().remove("theme");
        let out = validate_theme_file(&j).unwrap();
        assert_eq!(out, default_theme_settings());
    }

    #[test]
    fn validate_boolean_high_contrast_is_migrated() {
        let mut j = valid_theme_json();
        j["theme"]["highContrast"] = json!(true);
        assert_eq!(
            validate_theme_file(&j).unwrap().high_contrast,
            HighContrastChoice::On
        );
        let mut j = valid_theme_json();
        j["theme"]["highContrast"] = json!(false);
        assert_eq!(
            validate_theme_file(&j).unwrap().high_contrast,
            HighContrastChoice::Auto
        );
    }

    #[test]
    fn validate_invalid_present_values_are_rejected_with_codes() {
        let cases: Vec<(&str, serde_json::Value, &str)> = vec![
            ("theme", json!("neon"), "theme.invalidTheme"),
            (
                "accent",
                json!({"kind": "preset", "preset": "pink"}),
                "theme.invalidAccent",
            ),
            (
                "accent",
                json!({"kind": "custom", "hex": "#zzz"}),
                "theme.invalidAccent",
            ),
            (
                "panelThemes",
                json!({"dashboard": "dark", "nope": "dark"}),
                "theme.invalidPanelThemes",
            ),
            ("highContrast", json!("yes"), "theme.invalidHighContrast"),
            ("highContrast", json!(42), "theme.invalidHighContrast"),
            ("fontSize", json!("huge"), "theme.invalidFontSize"),
        ];
        for (field, value, code) in cases {
            let mut j = valid_theme_json();
            j["theme"][field] = value;
            let errs = validate_theme_file(&j).unwrap_err();
            assert!(errs.contains(&code.to_string()), "{field} → {errs:?}");
        }
        // theme bukan objek.
        let mut j = valid_theme_json();
        j["theme"] = json!("dark");
        assert!(validate_theme_file(&j)
            .unwrap_err()
            .contains(&"theme.invalidTheme".to_string()));
    }

    #[test]
    fn validate_header_codes() {
        let mut j = valid_theme_json();
        j["app"] = json!("X");
        j["kind"] = json!("backup");
        j["version"] = json!(2);
        j["exportedAt"] = json!("");
        let errs = validate_theme_file(&j).unwrap_err();
        assert!(errs.contains(&"theme.wrongApp".to_string()));
        assert!(errs.contains(&"theme.wrongKind".to_string()));
        assert!(errs.contains(&"theme.unsupportedVersion".to_string()));
        assert!(errs.contains(&"theme.invalidExportedAt".to_string()));
        assert_eq!(
            validate_theme_file(&json!([1])).unwrap_err(),
            vec!["theme.notObject".to_string()]
        );
    }

    #[test]
    fn theme_filename_uses_utc_date() {
        // Tengah hari lokal: tanggal UTC sama dengan tanggal lokal di
        // semua zona waktu yang wajar; konversi UTC-nya sendiri
        // mengikuti TS (toISOString). Diuji dengan jam 12:00 supaya
        // tidak bergantung pada TZ mesin sandbox.
        let dt = Local
            .with_ymd_and_hms(2026, 12, 6, 12, 0, 0)
            .single()
            .unwrap();
        assert_eq!(theme_filename(dt), "bountyswarm-theme-2026-12-06.json");
    }
}
