//! Cadangan/pulihkan data BountySwarm — port setia `src/backup/backup.ts`
//! (bagian murni) + `electron/backupStore.ts` (bagian file).
//!
//! Format cadangan: satu file JSON {app, version, exportedAt, scope,
//! scans, schedules, settings, auditLog}. Kunci API TIDAK termasuk —
//! keys.enc.json terikat ke keyring mesin ini dan tidak bisa dipulihkan
//! di mesin lain; bagian itu sengaja tidak dicadangkan.
//!
//! Pulihkan bersifat "semua-atau-tidak-sama-sekali": bila satu bagian
//! tidak valid, TIDAK ADA yang ditulis. Entri audit log dari cadangan
//! DITAMBAHKAN ke log yang ada (bukan mengganti) supaya jejak audit
//! tidak hilang; duplikat baris yang sama persis dilewati.
//!
//! Perbedaan yang didokumentasikan vs TS:
//! - `validate_backup_file` mengembalikan `Vec<String>` berisi KODE
//!   error (bukan pesan terjemahan); terjemahan dilakukan lapisan
//!   atas dari katalog `src/i18n/errors.ts`. Satu bagian yang gagal
//!   menyumbang satu kode pertama (sama seperti TS yang melempar
//!   di kegagalan pertama tiap bagian).
//! - Validasi scans memakai Deserialize `ScanRecord` yang bertipe:
//!   entri langkah/temuan/discarded yang bentuknya tidak sesuai
//!   struct (mis. langkah tanpa `stepId`) ditolak dengan kode
//!   `backup.historyInvalid`, sedangkan TS hanya me-cast begitu saja.

use crate::pipeline::ScanRecord;
use crate::scope::{validate_scope_file, ScopeFile};
use crate::settings::{
    default_settings, load_settings, validate_settings, AppSettings, ThemeChoice,
};
use crate::stores::history::{load_history, MAX_HISTORY_RECORDS};
use crate::stores::schedules::{load_schedules, validate_schedule_list, Schedule};
use crate::stores::scope::load_scope;
use crate::tools::ToolError;
use crate::validators::{AccentChoice, FontSizeChoice, HighContrastChoice, PanelTheme};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const BACKUP_VERSION: u32 = 1;
pub const MAX_AUDIT_LINES_IN_BACKUP: usize = 5000;

/// Satu baris audit log — port `AuditLine` di TS.
/// `detail` boleh hilang (TS: `detail?: unknown`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AuditLine {
    pub ts: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<serde_json::Value>,
}

/// Pengaturan yang ikut dicadangkan — semua field `AppSettings`
/// (nama JSON camelCase sama persis dengan TS).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettings {
    pub notifications_enabled: bool,
    pub theme: ThemeChoice,
    pub focus_mode: bool,
    pub updates_enabled: bool,
    pub panel_themes: BTreeMap<String, PanelTheme>,
    pub language: String,
    pub accent: AccentChoice,
    pub high_contrast: HighContrastChoice,
    pub font_size: FontSizeChoice,
}

impl From<&AppSettings> for BackupSettings {
    fn from(s: &AppSettings) -> Self {
        BackupSettings {
            notifications_enabled: s.notifications_enabled,
            theme: s.theme,
            focus_mode: s.focus_mode,
            updates_enabled: s.updates_enabled,
            panel_themes: s.panel_themes.clone(),
            language: s.language.clone(),
            accent: s.accent.clone(),
            high_contrast: s.high_contrast,
            font_size: s.font_size,
        }
    }
}

impl From<&BackupSettings> for AppSettings {
    fn from(s: &BackupSettings) -> Self {
        AppSettings {
            notifications_enabled: s.notifications_enabled,
            theme: s.theme,
            focus_mode: s.focus_mode,
            updates_enabled: s.updates_enabled,
            panel_themes: s.panel_themes.clone(),
            language: s.language.clone(),
            accent: s.accent.clone(),
            high_contrast: s.high_contrast,
            font_size: s.font_size,
        }
    }
}

/// Bagian-bagian cadangan (tanpa header file).
#[derive(Debug, Clone, PartialEq)]
pub struct BackupParts {
    pub scope: ScopeFile,
    pub scans: Vec<ScanRecord>,
    pub schedules: Vec<Schedule>,
    pub settings: BackupSettings,
    pub audit_log: Vec<AuditLine>,
}

impl Default for BackupParts {
    fn default() -> Self {
        BackupParts {
            scope: ScopeFile { programs: vec![] },
            scans: vec![],
            schedules: vec![],
            settings: BackupSettings::from(&default_settings()),
            audit_log: vec![],
        }
    }
}

/// File cadangan utuh — port `BackupFile` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub app: String,
    pub version: u32,
    pub exported_at: i64,
    pub scope: ScopeFile,
    pub scans: Vec<ScanRecord>,
    pub schedules: Vec<Schedule>,
    pub settings: BackupSettings,
    pub audit_log: Vec<AuditLine>,
}

/// Bangun file cadangan: scans dipotong ke 100 pertama,
/// audit log dipotong ke 5000 baris TERAKHIR.
pub fn build_backup_file(parts: BackupParts, now_ms: i64) -> BackupFile {
    let scans: Vec<ScanRecord> = parts.scans.into_iter().take(MAX_HISTORY_RECORDS).collect();
    let audit_log: Vec<AuditLine> = if parts.audit_log.len() > MAX_AUDIT_LINES_IN_BACKUP {
        parts.audit_log[parts.audit_log.len() - MAX_AUDIT_LINES_IN_BACKUP..].to_vec()
    } else {
        parts.audit_log
    };
    BackupFile {
        app: "BountySwarm".to_string(),
        version: BACKUP_VERSION,
        exported_at: now_ms,
        scope: parts.scope,
        scans,
        schedules: parts.schedules,
        settings: parts.settings,
        audit_log,
    }
}

/// Nama file default: bountyswarm-cadangan-YYYY-MM-DD.json
/// (tanggal lokal, sama seperti TS).
pub fn backup_filename(now: DateTime<Local>) -> String {
    format!("bountyswarm-cadangan-{}.json", now.format("%Y-%m-%d"))
}

const SEVERITIES: [&str; 5] = ["critical", "high", "medium", "low", "info"];

/// Validasi daftar scans (port `validateScans` di TS).
/// Mengembalikan kode error pertama, atau daftar record yang valid.
fn validate_scans(input: &serde_json::Value) -> Result<Vec<ScanRecord>, String> {
    let arr = match input.as_array() {
        Some(a) => a,
        None => return Err("backup.notArray".to_string()),
    };
    if arr.len() > MAX_HISTORY_RECORDS {
        return Err("backup.tooManyScans".to_string());
    }
    let mut out = Vec::new();
    for (i, r) in arr.iter().enumerate() {
        let _ = i;
        let obj = match r.as_object() {
            Some(o) => o,
            None => return Err("backup.scanNotObject".to_string()),
        };
        match obj.get("id").and_then(|v| v.as_str()) {
            Some(s) if !s.is_empty() => {}
            _ => return Err("backup.scanInvalidId".to_string()),
        }
        if obj.get("createdAt").and_then(|v| v.as_i64()).is_none()
            && obj.get("createdAt").and_then(|v| v.as_f64()).is_none()
        {
            return Err("backup.scanInvalidCreatedAt".to_string());
        }
        match obj.get("target").and_then(|v| v.as_str()) {
            Some(s) if !s.is_empty() => {}
            _ => return Err("backup.scanInvalidTarget".to_string()),
        }
        if obj.get("source").and_then(|v| v.as_str()).is_none() {
            return Err("backup.scanInvalidSource".to_string());
        }
        let steps_ok = obj.get("steps").is_some_and(|v| v.is_array());
        let findings_ok = obj.get("findings").is_some_and(|v| v.is_array());
        let discarded_ok = obj.get("discarded").is_some_and(|v| v.is_array());
        if !steps_ok || !findings_ok || !discarded_ok {
            return Err("backup.scanInvalidArrays".to_string());
        }
        if let Some(findings) = obj.get("findings").and_then(|v| v.as_array()) {
            for f in findings {
                let ok = f.as_object().is_some_and(|fo| {
                    fo.get("title").and_then(|v| v.as_str()).is_some()
                        && fo
                            .get("severity")
                            .and_then(|v| v.as_str())
                            .is_some_and(|s| SEVERITIES.contains(&s))
                });
                if !ok {
                    return Err("backup.scanInvalidFinding".to_string());
                }
            }
        }
        if obj.get("reportMarkdown").and_then(|v| v.as_str()).is_none() {
            return Err("backup.scanInvalidReport".to_string());
        }
        // Bentuk bertipe penuh (langkah/temuan/discarded) — lihat
        // catatan penyimpangan di header modul.
        let record: ScanRecord =
            serde_json::from_value(r.clone()).map_err(|_| "backup.historyInvalid".to_string())?;
        out.push(record);
    }
    Ok(out)
}

/// Validasi settings cadangan (port `validateSettings` di TS):
/// `notificationsEnabled`/`theme`/`focusMode` WAJIB valid (bila tidak,
/// kode `backup.settingsInvalid*`); field yang lebih baru
/// (`updatesEnabled`, `panelThemes`, `language`, `accent`,
/// `highContrast`, `fontSize`) hilang/tak valid → default.
fn validate_backup_settings(input: &serde_json::Value) -> Result<BackupSettings, String> {
    let obj = match input.as_object() {
        Some(o) => o,
        None => return Err("backup.settingsNotObject".to_string()),
    };
    match obj.get("notificationsEnabled").and_then(|v| v.as_bool()) {
        Some(_) => {}
        None => return Err("backup.settingsInvalidFlag".to_string()),
    }
    match obj.get("theme").and_then(|v| v.as_str()) {
        Some("system") | Some("dark") | Some("light") => {}
        _ => return Err("backup.settingsInvalidTheme".to_string()),
    }
    match obj.get("focusMode").and_then(|v| v.as_bool()) {
        Some(_) => {}
        None => return Err("backup.settingsInvalidFocus".to_string()),
    }
    // Field wajib sudah terbukti valid → delegasikan ke validator
    // settings penuh (field baru mendapat default yang sama).
    let full = validate_settings(input);
    Ok(BackupSettings::from(&full))
}

/// Validasi audit log cadangan (port `validateAuditLog` di TS).
fn validate_audit_log(input: &serde_json::Value) -> Result<Vec<AuditLine>, String> {
    let arr = match input.as_array() {
        Some(a) => a,
        None => return Err("backup.auditNotArray".to_string()),
    };
    if arr.len() > MAX_AUDIT_LINES_IN_BACKUP {
        return Err("backup.auditTooMany".to_string());
    }
    let mut out = Vec::new();
    for l in arr {
        let obj = match l.as_object() {
            Some(o) => o,
            None => return Err("backup.auditInvalidLine".to_string()),
        };
        let ts = match obj.get("ts").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => return Err("backup.auditInvalidLine".to_string()),
        };
        let event = match obj.get("event").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => return Err("backup.auditInvalidLine".to_string()),
        };
        out.push(AuditLine {
            ts,
            event,
            detail: obj.get("detail").cloned(),
        });
    }
    Ok(out)
}

/// Validasi file cadangan. Mengembalikan backup yang sudah divalidasi,
/// atau daftar KODE error (bukan pesan — terjemahan dilakukan lapisan
/// atas). Tidak pernah panic. Semua bagian diperiksa supaya pemanggil
/// mendapat seluruh kode sekaligus (sama seperti TS).
pub fn validate_backup_file(input: &serde_json::Value) -> Result<BackupFile, Vec<String>> {
    let mut errors: Vec<String> = Vec::new();
    let obj = match input.as_object() {
        Some(o) => o,
        None => return Err(vec!["backup.notObject".to_string()]),
    };
    if obj.get("app").and_then(|v| v.as_str()) != Some("BountySwarm") {
        errors.push("backup.wrongApp".to_string());
    }
    if obj.get("version").and_then(|v| v.as_u64()) != Some(BACKUP_VERSION as u64) {
        errors.push("backup.unsupportedVersion".to_string());
    }
    let exported_at = match obj.get("exportedAt").and_then(|v| v.as_i64()) {
        Some(n) => Some(n),
        None => {
            errors.push("backup.invalidExportedAt".to_string());
            None
        }
    };
    let scope = match obj.get("scope") {
        Some(v) => match validate_scope_file(v) {
            Ok(s) => Some(s),
            Err(e) => {
                errors.push(e.code);
                None
            }
        },
        None => {
            errors.push("scope.invalidFile".to_string());
            None
        }
    };
    let scans = match obj.get("scans") {
        Some(v) => match validate_scans(v) {
            Ok(s) => Some(s),
            Err(code) => {
                errors.push(code);
                None
            }
        },
        None => {
            errors.push("backup.notArray".to_string());
            None
        }
    };
    let schedules = match obj.get("schedules") {
        Some(v) => {
            let wrapped = serde_json::json!({ "schedules": v });
            match validate_schedule_list(&wrapped) {
                Ok(s) => Some(s),
                Err(e) => {
                    errors.push(e.code);
                    None
                }
            }
        }
        None => {
            errors.push("schedule.fileNotArray".to_string());
            None
        }
    };
    let settings = match obj.get("settings") {
        Some(v) => match validate_backup_settings(v) {
            Ok(s) => Some(s),
            Err(code) => {
                errors.push(code);
                None
            }
        },
        None => {
            errors.push("backup.settingsNotObject".to_string());
            None
        }
    };
    let audit_log = match obj.get("auditLog") {
        Some(v) => match validate_audit_log(v) {
            Ok(a) => Some(a),
            Err(code) => {
                errors.push(code);
                None
            }
        },
        None => {
            errors.push("backup.auditNotArray".to_string());
            None
        }
    };
    if !errors.is_empty() {
        return Err(errors);
    }
    // Semua Some di sini dijamin oleh pemeriksaan errors di atas.
    Ok(BackupFile {
        app: "BountySwarm".to_string(),
        version: BACKUP_VERSION,
        exported_at: exported_at.unwrap_or(0),
        scope: scope.unwrap(),
        scans: scans.unwrap(),
        schedules: schedules.unwrap(),
        settings: settings.unwrap(),
        audit_log: audit_log.unwrap(),
    })
}

/// Baris audit baru = yang belum ada di log saat ini
/// (bandingkan isi baris penuh, persis seperti TS).
pub fn audit_lines_to_append(
    existing_lines: &[String],
    backup_lines: &[AuditLine],
) -> Vec<AuditLine> {
    let existing: HashSet<String> = existing_lines
        .iter()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    backup_lines
        .iter()
        .filter(|l| {
            let json = serde_json::to_string(l).unwrap_or_default();
            !existing.contains(&json)
        })
        .cloned()
        .collect()
}

/// Path audit log: `<userData>/logs/audit.log`.
pub fn audit_log_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join("logs").join("audit.log")
}

/// Hasil baca audit log — port `AuditLogRead` di TS.
#[derive(Debug, Clone, PartialEq)]
pub struct AuditLogRead {
    /// Baris mentah (untuk dedupe).
    pub lines: Vec<String>,
    /// Baris yang berhasil di-parse.
    pub parsed: Vec<AuditLine>,
}

/// Baca audit log. File hilang → kosong; baris rusak dilewati
/// untuk `parsed` tapi tetap dihitung di `lines` mentah.
pub fn read_audit_log(user_data_dir: &Path) -> Result<AuditLogRead, ToolError> {
    let raw = match fs::read_to_string(audit_log_path(user_data_dir)) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AuditLogRead {
                lines: vec![],
                parsed: vec![],
            });
        }
        Err(e) => {
            return Err(ToolError::with("audit.unreadable", "detail", e.to_string()));
        }
    };
    let lines: Vec<String> = raw
        .split('\n')
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let mut parsed = Vec::new();
    for line in &lines {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
            if let Some(obj) = value.as_object() {
                let ts = obj.get("ts").and_then(|v| v.as_str());
                let event = obj.get("event").and_then(|v| v.as_str());
                if let (Some(ts), Some(event)) = (ts, event) {
                    parsed.push(AuditLine {
                        ts: ts.to_string(),
                        event: event.to_string(),
                        detail: obj.get("detail").cloned(),
                    });
                }
            }
        }
    }
    Ok(AuditLogRead { lines, parsed })
}

/// Baca semua bagian cadangan. Tiap bagian yang hilang/rusak diganti
/// default kosong dan dicatat di `warnings` (string Indonesia persis
/// seperti TS) supaya tidak ada data yang hilang diam-diam.
pub fn read_backup_parts(user_data_dir: &Path) -> (BackupParts, Vec<String>) {
    let mut warnings: Vec<String> = Vec::new();
    let scope = match load_scope(user_data_dir) {
        Ok(s) => s,
        Err(_) => {
            warnings.push("Scope program rusak/hilang — dicadangkan sebagai kosong.".to_string());
            ScopeFile { programs: vec![] }
        }
    };
    let scans = match load_history(user_data_dir) {
        Ok(s) => s,
        Err(_) => {
            warnings.push("Riwayat scan rusak/hilang — dicadangkan sebagai kosong.".to_string());
            vec![]
        }
    };
    let schedules = match load_schedules(user_data_dir) {
        Ok(s) => s,
        Err(_) => {
            warnings.push("Jadwal scan rusak/hilang — dicadangkan sebagai kosong.".to_string());
            vec![]
        }
    };
    let settings = match load_settings(user_data_dir) {
        Ok(s) => BackupSettings::from(&s),
        Err(_) => {
            warnings.push("Pengaturan rusak/hilang — dicadangkan sebagai default.".to_string());
            BackupSettings::from(&default_settings())
        }
    };
    let audit_log = read_audit_log(user_data_dir)
        .map(|r| r.parsed)
        .unwrap_or_default();
    (
        BackupParts {
            scope,
            scans,
            schedules,
            settings,
            audit_log,
        },
        warnings,
    )
}

/// Tambahkan baris audit dari cadangan ke log yang ada.
/// Mengembalikan jumlah yang ditambahkan (0 bila tidak ada baris).
pub fn append_audit_lines(user_data_dir: &Path, lines: &[AuditLine]) -> Result<usize, ToolError> {
    if lines.is_empty() {
        return Ok(0);
    }
    let dir = user_data_dir.join("logs");
    fs::create_dir_all(&dir)
        .map_err(|e| ToolError::with("audit.unreadable", "detail", e.to_string()))?;
    let mut text = String::new();
    for line in lines {
        let json = serde_json::to_string(line)
            .map_err(|e| ToolError::with("audit.unreadable", "detail", e.to_string()))?;
        text.push_str(&json);
        text.push('\n');
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(audit_log_path(user_data_dir))
        .map_err(|e| ToolError::with("audit.unreadable", "detail", e.to_string()))?;
    file.write_all(text.as_bytes())
        .map_err(|e| ToolError::with("audit.unreadable", "detail", e.to_string()))?;
    Ok(lines.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{Confidence, PlanSource, Severity};
    use crate::pipeline::{ScanRecord, ScanStepSummary, SlimFinding};
    use chrono::TimeZone;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn tmpdir(prefix: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-t8-{prefix}-{n}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_record(id: &str) -> ScanRecord {
        ScanRecord {
            id: id.to_string(),
            created_at: 1_700_000_000_000,
            target: "localhost".to_string(),
            program: None,
            schedule_id: None,
            source: PlanSource::Llm,
            steps: vec![ScanStepSummary {
                step_id: "s1".to_string(),
                tool: "nmap".to_string(),
                target: "localhost".to_string(),
                status: "ok".to_string(),
            }],
            findings: vec![SlimFinding {
                title: "Port terbuka".to_string(),
                severity: Severity::Medium,
                confidence: Confidence::High,
            }],
            discarded: vec![],
            report_markdown: "# Laporan".to_string(),
        }
    }

    fn sample_parts() -> BackupParts {
        BackupParts {
            scope: ScopeFile { programs: vec![] },
            scans: vec![sample_record("r1")],
            schedules: vec![],
            settings: BackupSettings::from(&default_settings()),
            audit_log: vec![AuditLine {
                ts: "2026-12-06T10:00:00.000Z".to_string(),
                event: "app.start".to_string(),
                detail: None,
            }],
        }
    }

    fn valid_backup_json() -> serde_json::Value {
        let file = build_backup_file(sample_parts(), 1_700_000_000_000);
        serde_json::to_value(&file).unwrap()
    }

    #[test]
    fn build_truncates_scans_to_100_and_audit_to_last_5000() {
        let mut parts = sample_parts();
        parts.scans = (0..150).map(|i| sample_record(&format!("r{i}"))).collect();
        parts.audit_log = (0..5003)
            .map(|i| AuditLine {
                ts: format!("t{i}"),
                event: "e".to_string(),
                detail: None,
            })
            .collect();
        let file = build_backup_file(parts, 42);
        assert_eq!(file.app, "BountySwarm");
        assert_eq!(file.version, BACKUP_VERSION);
        assert_eq!(file.exported_at, 42);
        assert_eq!(file.scans.len(), 100);
        assert_eq!(file.scans[0].id, "r0");
        assert_eq!(file.scans[99].id, "r99");
        assert_eq!(file.audit_log.len(), 5000);
        assert_eq!(file.audit_log[0].ts, "t3");
        assert_eq!(file.audit_log[4999].ts, "t5002");
    }

    #[test]
    fn backup_filename_uses_local_date() {
        let dt = Local
            .with_ymd_and_hms(2026, 12, 6, 10, 0, 0)
            .single()
            .unwrap();
        assert_eq!(backup_filename(dt), "bountyswarm-cadangan-2026-12-06.json");
    }

    #[test]
    fn validate_accepts_valid_backup() {
        let json = valid_backup_json();
        let out = validate_backup_file(&json).unwrap();
        assert_eq!(out.app, "BountySwarm");
        assert_eq!(out.version, 1);
        assert_eq!(out.exported_at, 1_700_000_000_000);
        assert_eq!(out.scans.len(), 1);
        assert_eq!(out.audit_log.len(), 1);
    }

    #[test]
    fn validate_rejects_non_object_and_wrong_headers() {
        assert_eq!(
            validate_backup_file(&json!([1, 2])).unwrap_err(),
            vec!["backup.notObject".to_string()]
        );
        let mut j = valid_backup_json();
        j["app"] = json!("Lain");
        j["version"] = json!(2);
        j["exportedAt"] = json!("kemarin");
        let errs = validate_backup_file(&j).unwrap_err();
        assert!(errs.contains(&"backup.wrongApp".to_string()));
        assert!(errs.contains(&"backup.unsupportedVersion".to_string()));
        assert!(errs.contains(&"backup.invalidExportedAt".to_string()));
    }

    #[test]
    fn validate_all_or_nothing_one_bad_section_fails() {
        // Scope rusak → Err walau bagian lain valid.
        let mut j = valid_backup_json();
        j["scope"] = json!({"programs": "bukan-array"});
        let errs = validate_backup_file(&j).unwrap_err();
        assert!(errs.contains(&"scope.programsNotArray".to_string()));
        // Audit > 5000 → Err.
        let mut j = valid_backup_json();
        let one_audit = json!({"ts": "t", "event": "e"});
        j["auditLog"] = serde_json::Value::Array(vec![one_audit; MAX_AUDIT_LINES_IN_BACKUP + 1]);
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.auditTooMany".to_string()));
        // Scans > 100 → Err.
        let mut j = valid_backup_json();
        let one = serde_json::to_value(sample_record("x")).unwrap();
        j["scans"] = serde_json::Value::Array(vec![one; MAX_HISTORY_RECORDS + 1]);
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.tooManyScans".to_string()));
        // Satu scan rusak → Err.
        let mut j = valid_backup_json();
        j["scans"][0]["target"] = json!("");
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.scanInvalidTarget".to_string()));
    }

    #[test]
    fn validate_settings_missing_newer_fields_get_defaults() {
        let mut j = valid_backup_json();
        j["settings"] = json!({
            "notificationsEnabled": false,
            "theme": "dark",
            "focusMode": true,
        });
        let out = validate_backup_file(&j).unwrap();
        assert!(!out.settings.notifications_enabled);
        assert_eq!(out.settings.theme, ThemeChoice::Dark);
        assert!(out.settings.focus_mode);
        assert!(out.settings.updates_enabled);
        assert!(out.settings.panel_themes.is_empty());
        assert_eq!(out.settings.language, "id");
        assert_eq!(out.settings.accent, crate::validators::default_accent());
        assert_eq!(out.settings.high_contrast, HighContrastChoice::Auto);
        assert_eq!(out.settings.font_size, FontSizeChoice::Medium);
    }

    #[test]
    fn validate_settings_required_fields_rejected() {
        let mut j = valid_backup_json();
        j["settings"]["notificationsEnabled"] = json!("yes");
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.settingsInvalidFlag".to_string()));
        let mut j = valid_backup_json();
        j["settings"]["theme"] = json!("neon");
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.settingsInvalidTheme".to_string()));
        let mut j = valid_backup_json();
        j["settings"]["focusMode"] = json!(1);
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.settingsInvalidFocus".to_string()));
        // Settings bukan objek.
        let mut j = valid_backup_json();
        j["settings"] = json!("bukan-objek");
        assert!(validate_backup_file(&j)
            .unwrap_err()
            .contains(&"backup.settingsNotObject".to_string()));
        // highContrast boolean lama dimigrasikan.
        let mut j = valid_backup_json();
        j["settings"]["highContrast"] = json!(true);
        assert_eq!(
            validate_backup_file(&j).unwrap().settings.high_contrast,
            HighContrastChoice::On
        );
    }

    #[test]
    fn validate_collects_codes_from_multiple_bad_sections() {
        let mut j = valid_backup_json();
        j["app"] = json!("X");
        j["auditLog"] = json!("bukan-array");
        let errs = validate_backup_file(&j).unwrap_err();
        assert!(errs.contains(&"backup.wrongApp".to_string()));
        assert!(errs.contains(&"backup.auditNotArray".to_string()));
    }

    #[test]
    fn audit_lines_to_append_dedupes_exact_lines() {
        let existing = vec![
            "{\"ts\":\"t1\",\"event\":\"app.start\"}".to_string(),
            "  ".to_string(),
        ];
        let backup = vec![
            AuditLine {
                ts: "t1".to_string(),
                event: "app.start".to_string(),
                detail: None,
            },
            AuditLine {
                ts: "t2".to_string(),
                event: "scan.recorded".to_string(),
                detail: Some(json!({"a": 1})),
            },
        ];
        let out = audit_lines_to_append(&existing, &backup);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].ts, "t2");
        // Baris dengan detail yang sama persis ter-dedupe; baris lain
        // (t1) tetap dikembalikan.
        let existing2 =
            vec!["{\"ts\":\"t2\",\"event\":\"scan.recorded\",\"detail\":{\"a\":1}}".to_string()];
        let out2 = audit_lines_to_append(&existing2, &backup);
        assert_eq!(out2.len(), 1);
        assert_eq!(out2[0].ts, "t1");
    }

    #[test]
    fn read_audit_log_missing_file_is_empty() {
        let dir = tmpdir("backup");
        let read = read_audit_log(&dir).unwrap();
        assert!(read.lines.is_empty());
        assert!(read.parsed.is_empty());
    }

    #[test]
    fn read_audit_log_skips_broken_lines_for_parsed_only() {
        let dir = tmpdir("backup");
        fs::create_dir_all(dir.join("logs")).unwrap();
        fs::write(
            audit_log_path(&dir),
            "{\"ts\":\"t1\",\"event\":\"app.start\"}\n\
             bukan json\n\
             {\"ts\":\"t2\"}\n\
             {\"ts\":\"t3\",\"event\":\"scan.recorded\",\"detail\":{\"x\":1}}\n",
        )
        .unwrap();
        let read = read_audit_log(&dir).unwrap();
        assert_eq!(read.lines.len(), 4);
        assert_eq!(read.parsed.len(), 2);
        assert_eq!(read.parsed[1].detail, Some(json!({"x": 1})));
    }

    #[test]
    fn append_audit_lines_appends_and_counts() {
        let dir = tmpdir("backup");
        assert_eq!(append_audit_lines(&dir, &[]).unwrap(), 0);
        let lines = vec![
            AuditLine {
                ts: "t1".to_string(),
                event: "app.start".to_string(),
                detail: None,
            },
            AuditLine {
                ts: "t2".to_string(),
                event: "scan.recorded".to_string(),
                detail: Some(json!({"a": 1})),
            },
        ];
        assert_eq!(append_audit_lines(&dir, &lines).unwrap(), 2);
        let read = read_audit_log(&dir).unwrap();
        assert_eq!(read.parsed.len(), 2);
        // Append lagi → menumpuk, bukan mengganti.
        assert_eq!(append_audit_lines(&dir, &lines[..1]).unwrap(), 1);
        assert_eq!(read_audit_log(&dir).unwrap().parsed.len(), 3);
    }

    #[test]
    fn read_backup_parts_empty_dir_is_defaults_no_warnings() {
        let dir = tmpdir("backup");
        let (parts, warnings) = read_backup_parts(&dir);
        assert!(warnings.is_empty());
        assert!(parts.scans.is_empty());
        assert!(parts.schedules.is_empty());
        assert!(parts.scope.programs.is_empty());
        assert_eq!(parts.settings, BackupSettings::from(&default_settings()));
        assert!(parts.audit_log.is_empty());
    }

    #[test]
    fn read_backup_parts_corrupt_sections_warn_in_indonesian() {
        let dir = tmpdir("backup");
        fs::write(dir.join("scope.json"), "{ rusak").unwrap();
        fs::write(dir.join("scans.json"), "{ rusak").unwrap();
        fs::write(dir.join("schedules.json"), "{ rusak").unwrap();
        fs::write(dir.join("settings.json"), "{ rusak").unwrap();
        let (parts, warnings) = read_backup_parts(&dir);
        assert_eq!(warnings.len(), 4);
        assert_eq!(
            warnings[0],
            "Scope program rusak/hilang — dicadangkan sebagai kosong."
        );
        assert_eq!(
            warnings[1],
            "Riwayat scan rusak/hilang — dicadangkan sebagai kosong."
        );
        assert_eq!(
            warnings[2],
            "Jadwal scan rusak/hilang — dicadangkan sebagai kosong."
        );
        assert_eq!(
            warnings[3],
            "Pengaturan rusak/hilang — dicadangkan sebagai default."
        );
        assert!(parts.scope.programs.is_empty());
        assert!(parts.scans.is_empty());
    }
}
