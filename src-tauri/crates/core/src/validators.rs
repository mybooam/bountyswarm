//! Validator murni — port setia dari modul TypeScript:
//! - `src/ui/panelThemes.ts` (Fase 23)
//! - `src/ui/accentColors.ts` (Fase 26)
//! - `src/ui/fontSize.ts` (Fase 29)
//! - `src/ui/highContrast.ts` (Fase 28 + 30)
//! - `src/i18n/strings.ts` — `isLanguage` (Fase 24)
//!
//! Aturan dan nilai default sama persis dengan aslinya; yang berbeda
//! hanya bentuknya (enum Rust + `serde_json::Value` sebagai input).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Bahasa UI (Fase 24)
// ---------------------------------------------------------------------------

/// Bahasa UI yang dikenal: 'id' | 'en'.
pub fn is_language_str(value: &str) -> bool {
    value == "id" || value == "en"
}

/// Port `isLanguage(x)`: true hanya untuk string "id" / "en".
pub fn is_language(value: &serde_json::Value) -> bool {
    value.as_str().is_some_and(is_language_str)
}

// ---------------------------------------------------------------------------
// Tema per-panel (Fase 23)
// ---------------------------------------------------------------------------

/// Tema satu panel: 'inherit' (ikut tema global), 'dark', 'light'.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PanelTheme {
    Inherit,
    Dark,
    Light,
}

pub const PANEL_THEMES: [PanelTheme; 3] = [PanelTheme::Inherit, PanelTheme::Dark, PanelTheme::Light];

pub const PANEL_IDS: [&str; 8] = [
    "dashboard", "team", "history", "hackerone", "stats", "weekly", "schedules", "settings",
];

/// Urutan putaran tombol tema panel: inherit → dark → light → inherit.
pub fn cycle_panel_theme(current: PanelTheme) -> PanelTheme {
    match current {
        PanelTheme::Inherit => PanelTheme::Dark,
        PanelTheme::Dark => PanelTheme::Light,
        PanelTheme::Light => PanelTheme::Inherit,
    }
}

/// Nilai data-theme untuk section, atau `None` bila ikut tema global.
pub fn resolve_panel_theme(
    panel_themes: &BTreeMap<String, PanelTheme>,
    panel_id: &str,
) -> Option<PanelTheme> {
    match panel_themes.get(panel_id) {
        Some(PanelTheme::Dark) | Some(PanelTheme::Light) => panel_themes.get(panel_id).copied(),
        _ => None,
    }
}

/// Bersihkan peta tema panel dari simpanan (buang panel tak dikenal /
/// nilai tak valid). Bukan objek → peta kosong.
pub fn validate_panel_themes(input: &serde_json::Value) -> BTreeMap<String, PanelTheme> {
    let mut out = BTreeMap::new();
    let Some(obj) = input.as_object() else {
        return out;
    };
    for (k, v) in obj {
        let Some(theme_str) = v.as_str() else {
            continue;
        };
        if !PANEL_IDS.contains(&k.as_str()) {
            continue;
        }
        let theme = match theme_str {
            "inherit" => PanelTheme::Inherit,
            "dark" => PanelTheme::Dark,
            "light" => PanelTheme::Light,
            _ => continue,
        };
        out.insert(k.clone(), theme);
    }
    out
}

// ---------------------------------------------------------------------------
// Warna aksen (Fase 26)
// ---------------------------------------------------------------------------

/// Id preset aksen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PresetId {
    Blue,
    Green,
    Purple,
    Orange,
    Red,
    Teal,
}

/// Pasangan hex terang+gelap tiap preset — nilai SAMA PERSIS dengan TS.
pub const ACCENT_PRESETS: [(PresetId, &str, &str); 6] = [
    (PresetId::Blue, "#0b5fff", "#2f81f7"),
    (PresetId::Green, "#1a7f37", "#3fb950"),
    (PresetId::Purple, "#8250df", "#a371f7"),
    (PresetId::Orange, "#bc4c00", "#f0883e"),
    (PresetId::Red, "#d1242f", "#ff7b72"),
    (PresetId::Teal, "#0f766e", "#2dd4bf"),
];

/// Pilihan aksen: preset atau hex kustom. Bentuk JSON sama dengan TS:
/// `{ "kind": "preset", "preset": "blue" }` / `{ "kind": "custom", "hex": "#..." }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AccentChoice {
    Preset { preset: PresetId },
    Custom { hex: String },
}

/// Aksen default: preset biru.
pub fn default_accent() -> AccentChoice {
    AccentChoice::Preset {
        preset: PresetId::Blue,
    }
}

/// Apakah pilihan ini sama dengan aksen default (preset biru).
pub fn is_default_accent(choice: &AccentChoice) -> bool {
    matches!(choice, AccentChoice::Preset { preset: PresetId::Blue })
}

/// Hex `#rrggbb` valid (persis `HEX_RE` di TS: /^#[0-9a-fA-F]{6}$/).
pub fn is_valid_hex(hex: &str) -> bool {
    hex.len() == 7
        && hex.starts_with('#')
        && hex[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Terangkan hex sebesar `amount` (0–1) menuju putih.
/// `lighten_hex("#000000", 0.3)` → `"#4d4d4d"`; putih tetap putih.
pub fn lighten_hex(hex: &str, amount: f64) -> String {
    let a = amount.clamp(0.0, 1.0);
    let n = u32::from_str_radix(&hex[1..], 16).unwrap_or(0);
    let r = ((n >> 16) & 0xff) as f64;
    let g = ((n >> 8) & 0xff) as f64;
    let b = (n & 0xff) as f64;
    let mix = |c: f64| (c + (255.0 - c) * a).round() as u32;
    format!("#{:02x}{:02x}{:02x}", mix(r), mix(g), mix(b))
}

/// Pasangan hex terang+gelap untuk satu pilihan aksen.
/// Hex kustom: varian gelap diturunkan dengan `lighten_hex(hex, 0.3)`.
pub fn resolve_accent(choice: &AccentChoice) -> (String, String) {
    match choice {
        AccentChoice::Custom { hex } => {
            let light = hex.to_lowercase();
            let dark = lighten_hex(&light, 0.3);
            (light, dark)
        }
        AccentChoice::Preset { preset } => {
            let (_, light, dark) = ACCENT_PRESETS
                .iter()
                .find(|(id, _, _)| id == preset)
                .copied()
                .unwrap_or((PresetId::Blue, "#0b5fff", "#2f81f7"));
            (light.to_string(), dark.to_string())
        }
    }
}

/// Bersihkan pilihan aksen dari simpanan (preset/hex tak valid → default biru).
pub fn validate_accent(input: &serde_json::Value) -> AccentChoice {
    let Some(obj) = input.as_object() else {
        return default_accent();
    };
    if obj.get("kind").and_then(|v| v.as_str()) == Some("preset") {
        if let Some(preset_str) = obj.get("preset").and_then(|v| v.as_str()) {
            let preset = match preset_str {
                "blue" => Some(PresetId::Blue),
                "green" => Some(PresetId::Green),
                "purple" => Some(PresetId::Purple),
                "orange" => Some(PresetId::Orange),
                "red" => Some(PresetId::Red),
                "teal" => Some(PresetId::Teal),
                _ => None,
            };
            if let Some(preset) = preset {
                return AccentChoice::Preset { preset };
            }
        }
    }
    if obj.get("kind").and_then(|v| v.as_str()) == Some("custom") {
        if let Some(hex) = obj.get("hex").and_then(|v| v.as_str()) {
            if is_valid_hex(hex) {
                return AccentChoice::Custom {
                    hex: hex.to_lowercase(),
                };
            }
        }
    }
    default_accent()
}

// ---------------------------------------------------------------------------
// Ukuran font (Fase 29)
// ---------------------------------------------------------------------------

/// Ukuran font aplikasi.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FontSizeChoice {
    Small,
    Medium,
    Large,
    Xlarge,
}

pub const FONT_SIZE_CHOICES: [FontSizeChoice; 4] = [
    FontSizeChoice::Small,
    FontSizeChoice::Medium,
    FontSizeChoice::Large,
    FontSizeChoice::Xlarge,
];

pub const DEFAULT_FONT_SIZE: FontSizeChoice = FontSizeChoice::Medium;

/// Ukuran font root (px) per pilihan; medium = 16 sama dengan default browser.
pub fn resolve_font_size(choice: FontSizeChoice) -> u32 {
    match choice {
        FontSizeChoice::Small => 14,
        FontSizeChoice::Medium => 16,
        FontSizeChoice::Large => 18,
        FontSizeChoice::Xlarge => 20,
    }
}

/// Bersihkan pilihan ukuran font dari simpanan (tak dikenal → 'medium').
pub fn validate_font_size(input: &serde_json::Value) -> FontSizeChoice {
    match input.as_str() {
        Some("small") => FontSizeChoice::Small,
        Some("medium") => FontSizeChoice::Medium,
        Some("large") => FontSizeChoice::Large,
        Some("xlarge") => FontSizeChoice::Xlarge,
        _ => DEFAULT_FONT_SIZE,
    }
}

// ---------------------------------------------------------------------------
// Mode kontras tinggi (Fase 28 + 30)
// ---------------------------------------------------------------------------

/// Palet kontras tinggi — SATU-SATUNYA sumber nilai warna HC
/// (nilai sama persis dengan `highContrast.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContrastPalette {
    pub bg: &'static str,
    pub card: &'static str,
    pub surface: &'static str,
    pub border: &'static str,
    pub text: &'static str,
    pub muted: &'static str,
    pub accent: &'static str,
    pub green: &'static str,
    pub amber: &'static str,
    pub danger: &'static str,
    pub warn_bg: &'static str,
    pub warn_border: &'static str,
}

pub const HIGH_CONTRAST_LIGHT: ContrastPalette = ContrastPalette {
    bg: "#ffffff",
    card: "#ffffff",
    surface: "#ffffff",
    border: "#000000",
    text: "#000000",
    muted: "#1a1a1a",
    accent: "#003fa3",
    green: "#005a1e",
    amber: "#6b3d00",
    danger: "#a50000",
    warn_bg: "#fff3cd",
    warn_border: "#000000",
};

pub const HIGH_CONTRAST_DARK: ContrastPalette = ContrastPalette {
    bg: "#000000",
    card: "#000000",
    surface: "#0a0a0a",
    border: "#ffffff",
    text: "#ffffff",
    muted: "#e0e0e0",
    accent: "#7ab8ff",
    green: "#4ade80",
    amber: "#fbbf24",
    danger: "#ff6b6b",
    warn_bg: "#2a2210",
    warn_border: "#ffffff",
};

/// Luminansi relatif WCAG (0–1) dari warna hex #rrggbb.
/// Hex tak valid → `Err` (TS melempar `Error` di titik yang sama).
pub fn relative_luminance(hex: &str) -> Result<f64, String> {
    let hex = hex.trim();
    if hex.len() != 7 || !hex.starts_with('#') || !hex[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("Warna hex tidak valid: {hex}"));
    }
    let channels: Vec<f64> = [0, 2, 4]
        .iter()
        .map(|&i| {
            let c = u32::from_str_radix(&hex[1 + i..1 + i + 2], 16).unwrap_or(0) as f64 / 255.0;
            if c <= 0.03928 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        })
        .collect();
    Ok(0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2])
}

/// Rasio kontras WCAG antara dua warna hex (1–21).
pub fn contrast_ratio(fg: &str, bg: &str) -> Result<f64, String> {
    let l1 = relative_luminance(fg)?;
    let l2 = relative_luminance(bg)?;
    let (hi, lo) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
    Ok((hi + 0.05) / (lo + 0.05))
}

/// Lolos WCAG AA untuk teks normal (≥ 4.5) atau teks besar (≥ 3.0).
/// Beda kecil dari TS: hex tak valid mengembalikan `false`, bukan melempar.
pub fn meets_wcag_aa(fg: &str, bg: &str, large_text: bool) -> bool {
    contrast_ratio(fg, bg).map(|r| r >= if large_text { 3.0 } else { 4.5 }).unwrap_or(false)
}

/// Pilihan kontras tinggi (Fase 30): 'auto' = ikut prefers-contrast OS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HighContrastChoice {
    Auto,
    On,
    Off,
}

pub const HIGH_CONTRAST_CHOICES: [HighContrastChoice; 3] = [
    HighContrastChoice::Auto,
    HighContrastChoice::On,
    HighContrastChoice::Off,
];

pub const DEFAULT_HIGH_CONTRAST: HighContrastChoice = HighContrastChoice::Auto;

/// Apakah kontras tinggi aktif untuk pilihan + preferensi OS saat ini.
pub fn resolve_high_contrast(choice: HighContrastChoice, os_prefers_more: bool) -> bool {
    match choice {
        HighContrastChoice::On => true,
        HighContrastChoice::Off => false,
        HighContrastChoice::Auto => os_prefers_more,
    }
}

/// Bersihkan pilihan kontras tinggi dari simpanan; migrasikan boolean
/// lama (true → 'on', false → 'auto'). Nilai lain → 'auto'.
pub fn validate_high_contrast(input: &serde_json::Value) -> HighContrastChoice {
    if let Some(b) = input.as_bool() {
        return if b {
            HighContrastChoice::On
        } else {
            HighContrastChoice::Auto
        };
    }
    match input.as_str() {
        Some("auto") => HighContrastChoice::Auto,
        Some("on") => HighContrastChoice::On,
        Some("off") => HighContrastChoice::Off,
        _ => DEFAULT_HIGH_CONTRAST,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn language_accepts_only_id_and_en() {
        assert!(is_language(&json!("id")));
        assert!(is_language(&json!("en")));
        assert!(!is_language(&json!("fr")));
        assert!(!is_language(&json!("ID")));
        assert!(!is_language(&json!(42)));
        assert!(!is_language(&json!(null)));
    }

    #[test]
    fn panel_theme_cycle_wraps_around() {
        assert_eq!(cycle_panel_theme(PanelTheme::Inherit), PanelTheme::Dark);
        assert_eq!(cycle_panel_theme(PanelTheme::Dark), PanelTheme::Light);
        assert_eq!(cycle_panel_theme(PanelTheme::Light), PanelTheme::Inherit);
    }

    #[test]
    fn panel_theme_resolve_returns_only_dark_or_light() {
        let mut map = BTreeMap::new();
        map.insert("dashboard".to_string(), PanelTheme::Dark);
        map.insert("team".to_string(), PanelTheme::Inherit);
        assert_eq!(resolve_panel_theme(&map, "dashboard"), Some(PanelTheme::Dark));
        assert_eq!(resolve_panel_theme(&map, "team"), None);
        assert_eq!(resolve_panel_theme(&map, "history"), None);
    }

    #[test]
    fn validate_panel_themes_keeps_known_drops_unknown() {
        let cleaned = validate_panel_themes(&json!({
            "dashboard": "dark",
            "settings": "light",
            "nope": "dark",
            "history": "weird",
            "stats": 42
        }));
        assert_eq!(cleaned.len(), 2);
        assert_eq!(cleaned.get("dashboard"), Some(&PanelTheme::Dark));
        assert_eq!(cleaned.get("settings"), Some(&PanelTheme::Light));
        assert!(validate_panel_themes(&json!(null)).is_empty());
        assert!(validate_panel_themes(&json!([1, 2])).is_empty());
        assert!(validate_panel_themes(&json!("dark")).is_empty());
    }

    #[test]
    fn hex_validation_matches_ts_regex() {
        assert!(is_valid_hex("#0b5fff"));
        assert!(is_valid_hex("#ABCDEF"));
        assert!(!is_valid_hex("#fff"));
        assert!(!is_valid_hex("0b5fff"));
        assert!(!is_valid_hex("#gggggg"));
        assert!(!is_valid_hex("#0b5ffff"));
        assert!(!is_valid_hex(""));
    }

    #[test]
    fn lighten_hex_known_values() {
        assert_eq!(lighten_hex("#000000", 0.3), "#4d4d4d");
        assert_eq!(lighten_hex("#ffffff", 0.3), "#ffffff");
        // Amount di-clamp ke 0–1 seperti TS.
        assert_eq!(lighten_hex("#000000", 2.0), "#ffffff");
        assert_eq!(lighten_hex("#000000", -1.0), "#000000");
    }

    #[test]
    fn accent_resolve_preset_and_custom() {
        let (light, dark) = resolve_accent(&AccentChoice::Preset { preset: PresetId::Blue });
        assert_eq!((light.as_str(), dark.as_str()), ("#0b5fff", "#2f81f7"));
        let (light, dark) = resolve_accent(&AccentChoice::Custom { hex: "#000000".to_string() });
        assert_eq!((light.as_str(), dark.as_str()), ("#000000", "#4d4d4d"));
        // Hex kustom di-lowercase seperti TS.
        let (light, _) = resolve_accent(&AccentChoice::Custom { hex: "#ABCDEF".to_string() });
        assert_eq!(light, "#abcdef");
        assert!(is_default_accent(&default_accent()));
        assert!(!is_default_accent(&AccentChoice::Preset { preset: PresetId::Red }));
    }

    #[test]
    fn validate_accent_rejects_unknown_and_lowercases_custom() {
        assert_eq!(validate_accent(&json!({"kind": "preset", "preset": "pink"})), default_accent());
        assert_eq!(validate_accent(&json!({"kind": "preset", "preset": "red"})), AccentChoice::Preset { preset: PresetId::Red });
        assert_eq!(
            validate_accent(&json!({"kind": "custom", "hex": "#ABCDEF"})),
            AccentChoice::Custom { hex: "#abcdef".to_string() }
        );
        assert_eq!(validate_accent(&json!({"kind": "custom", "hex": "#zzz"})), default_accent());
        assert_eq!(validate_accent(&json!({"kind": "weird"})), default_accent());
        assert_eq!(validate_accent(&json!(null)), default_accent());
        assert_eq!(validate_accent(&json!("blue")), default_accent());
    }

    #[test]
    fn font_size_validate_and_resolve() {
        assert_eq!(validate_font_size(&json!("small")), FontSizeChoice::Small);
        assert_eq!(validate_font_size(&json!("xlarge")), FontSizeChoice::Xlarge);
        assert_eq!(validate_font_size(&json!("huge")), FontSizeChoice::Medium);
        assert_eq!(validate_font_size(&json!(18)), FontSizeChoice::Medium);
        assert_eq!(resolve_font_size(FontSizeChoice::Small), 14);
        assert_eq!(resolve_font_size(FontSizeChoice::Medium), 16);
        assert_eq!(resolve_font_size(FontSizeChoice::Large), 18);
        assert_eq!(resolve_font_size(FontSizeChoice::Xlarge), 20);
    }

    #[test]
    fn high_contrast_resolve_matrix() {
        assert!(resolve_high_contrast(HighContrastChoice::On, false));
        assert!(!resolve_high_contrast(HighContrastChoice::Off, true));
        assert!(resolve_high_contrast(HighContrastChoice::Auto, true));
        assert!(!resolve_high_contrast(HighContrastChoice::Auto, false));
    }

    #[test]
    fn high_contrast_validate_with_boolean_migration() {
        assert_eq!(validate_high_contrast(&json!(true)), HighContrastChoice::On);
        assert_eq!(validate_high_contrast(&json!(false)), HighContrastChoice::Auto);
        assert_eq!(validate_high_contrast(&json!("off")), HighContrastChoice::Off);
        assert_eq!(validate_high_contrast(&json!("on")), HighContrastChoice::On);
        assert_eq!(validate_high_contrast(&json!("auto")), HighContrastChoice::Auto);
        assert_eq!(validate_high_contrast(&json!("yes")), HighContrastChoice::Auto);
        assert_eq!(validate_high_contrast(&json!(42)), HighContrastChoice::Auto);
        assert_eq!(validate_high_contrast(&json!(null)), HighContrastChoice::Auto);
    }

    #[test]
    fn wcag_luminance_and_ratios_match_ts_values() {
        // Hitam vs putih = 21:1; warna yang sama = 1:1.
        let bw = contrast_ratio("#000000", "#ffffff").unwrap();
        assert!((bw - 21.0).abs() < 0.01, "hitam/putih: {bw}");
        assert!((contrast_ratio("#123456", "#123456").unwrap() - 1.0).abs() < 0.001);
        // Palet HC: semua pasangan teks/latar lolos AA (≥ 4.5).
        assert!(meets_wcag_aa(HIGH_CONTRAST_LIGHT.text, HIGH_CONTRAST_LIGHT.bg, false));
        assert!(meets_wcag_aa(HIGH_CONTRAST_LIGHT.muted, HIGH_CONTRAST_LIGHT.bg, false));
        assert!(meets_wcag_aa(HIGH_CONTRAST_DARK.text, HIGH_CONTRAST_DARK.bg, false));
        assert!(meets_wcag_aa(HIGH_CONTRAST_DARK.muted, HIGH_CONTRAST_DARK.bg, false));
        // Hex tak valid: error di luminance, false di meets_wcag_aa (beda kecil dari TS yang melempar).
        assert!(relative_luminance("#zzz").is_err());
        assert!(!meets_wcag_aa("#zzz", "#ffffff", false));
    }
}
