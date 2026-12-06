//! Audit log — port setia `src/security/auditLog.ts`.
//!
//! Setiap perintah Boss / tool / keputusan agen ditambahkan sebagai satu
//! baris JSON ke `<userData>/logs/audit.log`. Secret tidak pernah ditulis:
//! `redact()` mengganti nilai kunci sensitif dengan `"[REDACTED]"`.
//! Kegagalan tulis TIDAK PERNAH panic (peringatan ke stderr bila bukan
//! production, sama seperti TS).

use chrono::Utc;
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

/// Semua event audit — nama string SAMA PERSIS dengan `AuditEvent` di TS
/// (52 event, urutan sama). Tambah event baru di sini + di TS bersamaan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum AuditEvent {
    #[serde(rename = "app.start")]
    AppStart,
    #[serde(rename = "boss.command")]
    BossCommand,
    #[serde(rename = "planner.plan_created")]
    PlannerPlanCreated,
    #[serde(rename = "planner.llm_failed")]
    PlannerLlmFailed,
    #[serde(rename = "analyst.completed")]
    AnalystCompleted,
    #[serde(rename = "reporter.completed")]
    ReporterCompleted,
    #[serde(rename = "report.submitted")]
    ReportSubmitted,
    #[serde(rename = "approval.requested")]
    ApprovalRequested,
    #[serde(rename = "approval.granted")]
    ApprovalGranted,
    #[serde(rename = "approval.denied")]
    ApprovalDenied,
    #[serde(rename = "tool.called")]
    ToolCalled,
    #[serde(rename = "tool.blocked_no_approval")]
    ToolBlockedNoApproval,
    #[serde(rename = "tool.blocked_out_of_scope")]
    ToolBlockedOutOfScope,
    #[serde(rename = "scope.saved")]
    ScopeSaved,
    #[serde(rename = "scope.save_failed")]
    ScopeSaveFailed,
    #[serde(rename = "scope.exported")]
    ScopeExported,
    #[serde(rename = "scope.imported")]
    ScopeImported,
    #[serde(rename = "scan.recorded")]
    ScanRecorded,
    #[serde(rename = "scan.record_failed")]
    ScanRecordFailed,
    #[serde(rename = "scan.deleted")]
    ScanDeleted,
    #[serde(rename = "report.attachments_uploaded")]
    ReportAttachmentsUploaded,
    #[serde(rename = "report.attachments_skipped")]
    ReportAttachmentsSkipped,
    #[serde(rename = "report.exported")]
    ReportExported,
    #[serde(rename = "history.exported")]
    HistoryExported,
    #[serde(rename = "backup.exported")]
    BackupExported,
    #[serde(rename = "backup.restored")]
    BackupRestored,
    #[serde(rename = "backup.restore_failed")]
    BackupRestoreFailed,
    #[serde(rename = "update.available")]
    UpdateAvailable,
    #[serde(rename = "update.downloaded")]
    UpdateDownloaded,
    #[serde(rename = "update.installed")]
    UpdateInstalled,
    #[serde(rename = "update.check_failed")]
    UpdateCheckFailed,
    #[serde(rename = "audit.exported")]
    AuditExported,
    #[serde(rename = "theme.exported")]
    ThemeExported,
    #[serde(rename = "theme.imported")]
    ThemeImported,
    #[serde(rename = "theme.import_failed")]
    ThemeImportFailed,
    #[serde(rename = "hackerone.imported")]
    HackeroneImported,
    #[serde(rename = "hackerone.import_failed")]
    HackeroneImportFailed,
    #[serde(rename = "notification.shown")]
    NotificationShown,
    #[serde(rename = "settings.saved")]
    SettingsSaved,
    #[serde(rename = "schedule.created")]
    ScheduleCreated,
    #[serde(rename = "schedule.updated")]
    ScheduleUpdated,
    #[serde(rename = "schedule.deleted")]
    ScheduleDeleted,
    #[serde(rename = "schedule.ran")]
    ScheduleRan,
    #[serde(rename = "schedule.run_failed")]
    ScheduleRunFailed,
    #[serde(rename = "schedule.skipped")]
    ScheduleSkipped,
    #[serde(rename = "schedule.load_failed")]
    ScheduleLoadFailed,
    #[serde(rename = "templates.updated")]
    TemplatesUpdated,
    #[serde(rename = "templates.update_failed")]
    TemplatesUpdateFailed,
    #[serde(rename = "key.saved")]
    KeySaved,
    #[serde(rename = "key.deleted")]
    KeyDeleted,
    #[serde(rename = "key.save_failed")]
    KeySaveFailed,
    #[serde(rename = "error")]
    Error,
}

impl AuditEvent {
    /// Nama event persis seperti di log (mis. `"app.start"`).
    pub fn as_str(&self) -> &'static str {
        match self {
            AuditEvent::AppStart => "app.start",
            AuditEvent::BossCommand => "boss.command",
            AuditEvent::PlannerPlanCreated => "planner.plan_created",
            AuditEvent::PlannerLlmFailed => "planner.llm_failed",
            AuditEvent::AnalystCompleted => "analyst.completed",
            AuditEvent::ReporterCompleted => "reporter.completed",
            AuditEvent::ReportSubmitted => "report.submitted",
            AuditEvent::ApprovalRequested => "approval.requested",
            AuditEvent::ApprovalGranted => "approval.granted",
            AuditEvent::ApprovalDenied => "approval.denied",
            AuditEvent::ToolCalled => "tool.called",
            AuditEvent::ToolBlockedNoApproval => "tool.blocked_no_approval",
            AuditEvent::ToolBlockedOutOfScope => "tool.blocked_out_of_scope",
            AuditEvent::ScopeSaved => "scope.saved",
            AuditEvent::ScopeSaveFailed => "scope.save_failed",
            AuditEvent::ScopeExported => "scope.exported",
            AuditEvent::ScopeImported => "scope.imported",
            AuditEvent::ScanRecorded => "scan.recorded",
            AuditEvent::ScanRecordFailed => "scan.record_failed",
            AuditEvent::ScanDeleted => "scan.deleted",
            AuditEvent::ReportAttachmentsUploaded => "report.attachments_uploaded",
            AuditEvent::ReportAttachmentsSkipped => "report.attachments_skipped",
            AuditEvent::ReportExported => "report.exported",
            AuditEvent::HistoryExported => "history.exported",
            AuditEvent::BackupExported => "backup.exported",
            AuditEvent::BackupRestored => "backup.restored",
            AuditEvent::BackupRestoreFailed => "backup.restore_failed",
            AuditEvent::UpdateAvailable => "update.available",
            AuditEvent::UpdateDownloaded => "update.downloaded",
            AuditEvent::UpdateInstalled => "update.installed",
            AuditEvent::UpdateCheckFailed => "update.check_failed",
            AuditEvent::AuditExported => "audit.exported",
            AuditEvent::ThemeExported => "theme.exported",
            AuditEvent::ThemeImported => "theme.imported",
            AuditEvent::ThemeImportFailed => "theme.import_failed",
            AuditEvent::HackeroneImported => "hackerone.imported",
            AuditEvent::HackeroneImportFailed => "hackerone.import_failed",
            AuditEvent::NotificationShown => "notification.shown",
            AuditEvent::SettingsSaved => "settings.saved",
            AuditEvent::ScheduleCreated => "schedule.created",
            AuditEvent::ScheduleUpdated => "schedule.updated",
            AuditEvent::ScheduleDeleted => "schedule.deleted",
            AuditEvent::ScheduleRan => "schedule.ran",
            AuditEvent::ScheduleRunFailed => "schedule.run_failed",
            AuditEvent::ScheduleSkipped => "schedule.skipped",
            AuditEvent::ScheduleLoadFailed => "schedule.load_failed",
            AuditEvent::TemplatesUpdated => "templates.updated",
            AuditEvent::TemplatesUpdateFailed => "templates.update_failed",
            AuditEvent::KeySaved => "key.saved",
            AuditEvent::KeyDeleted => "key.deleted",
            AuditEvent::KeySaveFailed => "key.save_failed",
            AuditEvent::Error => "error",
        }
    }

    /// Semua event, urutan sama dengan union TS.
    pub fn all() -> &'static [AuditEvent] {
        &[
            AuditEvent::AppStart,
            AuditEvent::BossCommand,
            AuditEvent::PlannerPlanCreated,
            AuditEvent::PlannerLlmFailed,
            AuditEvent::AnalystCompleted,
            AuditEvent::ReporterCompleted,
            AuditEvent::ReportSubmitted,
            AuditEvent::ApprovalRequested,
            AuditEvent::ApprovalGranted,
            AuditEvent::ApprovalDenied,
            AuditEvent::ToolCalled,
            AuditEvent::ToolBlockedNoApproval,
            AuditEvent::ToolBlockedOutOfScope,
            AuditEvent::ScopeSaved,
            AuditEvent::ScopeSaveFailed,
            AuditEvent::ScopeExported,
            AuditEvent::ScopeImported,
            AuditEvent::ScanRecorded,
            AuditEvent::ScanRecordFailed,
            AuditEvent::ScanDeleted,
            AuditEvent::ReportAttachmentsUploaded,
            AuditEvent::ReportAttachmentsSkipped,
            AuditEvent::ReportExported,
            AuditEvent::HistoryExported,
            AuditEvent::BackupExported,
            AuditEvent::BackupRestored,
            AuditEvent::BackupRestoreFailed,
            AuditEvent::UpdateAvailable,
            AuditEvent::UpdateDownloaded,
            AuditEvent::UpdateInstalled,
            AuditEvent::UpdateCheckFailed,
            AuditEvent::AuditExported,
            AuditEvent::ThemeExported,
            AuditEvent::ThemeImported,
            AuditEvent::ThemeImportFailed,
            AuditEvent::HackeroneImported,
            AuditEvent::HackeroneImportFailed,
            AuditEvent::NotificationShown,
            AuditEvent::SettingsSaved,
            AuditEvent::ScheduleCreated,
            AuditEvent::ScheduleUpdated,
            AuditEvent::ScheduleDeleted,
            AuditEvent::ScheduleRan,
            AuditEvent::ScheduleRunFailed,
            AuditEvent::ScheduleSkipped,
            AuditEvent::ScheduleLoadFailed,
            AuditEvent::TemplatesUpdated,
            AuditEvent::TemplatesUpdateFailed,
            AuditEvent::KeySaved,
            AuditEvent::KeyDeleted,
            AuditEvent::KeySaveFailed,
            AuditEvent::Error,
        ]
    }
}

/// Kunci yang di-redact — sama dengan `REDACT` di TS (dibandingkan
/// case-insensitive, jadi "apiKey", "APIKEY", "ApiKey" semua kena).
const REDACT_KEYS: [&str; 6] = ["apikey", "key", "token", "secret", "password", "authorization"];

/// Ganti nilai kunci sensitif dengan `"[REDACTED]"` secara rekursif
/// (objek + array). Nilai lain dikembalikan apa adanya.
pub fn redact(value: &serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(redact).collect())
        }
        serde_json::Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                if REDACT_KEYS.contains(&k.to_lowercase().as_str()) {
                    out.insert(k.clone(), serde_json::Value::String("[REDACTED]".to_string()));
                } else {
                    out.insert(k.clone(), redact(v));
                }
            }
            serde_json::Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Satu entri audit sebagai JSON (tanpa newline) — fungsi murni, bisa diuji.
/// `ts` harus ISO 8601 UTC ala `Date.toISOString()` (`...T...:...:....Z`).
pub fn entry_json(event: AuditEvent, detail: &serde_json::Value, ts: &str) -> String {
    let entry = serde_json::json!({
        "ts": ts,
        "event": event.as_str(),
        "detail": redact(detail),
    });
    serde_json::to_string(&entry).unwrap_or_else(|_| "{\"ts\":\"\",\"event\":\"error\",\"detail\":{}}".to_string())
}

/// Timestamp sekarang, format sama dengan `Date.toISOString()` di JS:
/// `2026-12-06T13:34:38.123Z` (millidetik, diakhiri Z).
pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

fn audit_inner(user_data_dir: &Path, event: AuditEvent, detail: &serde_json::Value) -> io::Result<()> {
    let dir = user_data_dir.join("logs");
    fs::create_dir_all(&dir)?;
    let line = entry_json(event, detail, &now_iso());
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("audit.log"))?;
    writeln!(file, "{line}")?;
    Ok(())
}

/// Tambahkan satu entri audit (sinkron, append JSONL).
/// Gagal tulis TIDAK PERNAH panic; hanya peringatan ke stderr
/// bila `NODE_ENV` bukan `production` (sama seperti TS).
pub fn audit(user_data_dir: &Path, event: AuditEvent, detail: &serde_json::Value) {
    if let Err(e) = audit_inner(user_data_dir, event, detail) {
        let production = std::env::var("NODE_ENV").map(|v| v == "production").unwrap_or(false);
        if !production {
            eprintln!("[audit] failed to write entry {event:?}: {e}");
        }
    }
}

/// Detail kosong — padanan `detail = {}` di TS.
pub fn empty_detail() -> serde_json::Value {
    serde_json::Value::Object(serde_json::Map::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_user_data() -> std::path::PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-core-audit-test-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn redact_replaces_secret_keys() {
        let out = redact(&json!({
            "apiKey": "sk-secret",
            "token": "t",
            "secret": "s",
            "password": "p",
            "authorization": "Bearer x",
            "key": "k",
            "title": "Port 22 terbuka"
        }));
        for k in ["apiKey", "token", "secret", "password", "authorization", "key"] {
            assert_eq!(out[k], json!("[REDACTED]"), "kunci {k}");
        }
        assert_eq!(out["title"], json!("Port 22 terbuka"));
    }

    #[test]
    fn redact_is_case_insensitive() {
        let out = redact(&json!({
            "APIKEY": "a",
            "ApiKey": "b",
            "TOKEN": "c",
            "Secret": "d",
            "PASSWORD": "e",
            "Authorization": "f"
        }));
        for (k, v) in out.as_object().unwrap() {
            assert_eq!(v, &json!("[REDACTED]"), "kunci {k}");
        }
    }

    #[test]
    fn redact_recurses_into_nested_objects_and_arrays() {
        let out = redact(&json!({
            "nested": { "apiKey": "x", "safe": 1 },
            "list": [{ "token": "y" }, { "ok": true }],
            "plain": [1, "a", null]
        }));
        assert_eq!(out["nested"]["apiKey"], json!("[REDACTED]"));
        assert_eq!(out["nested"]["safe"], json!(1));
        assert_eq!(out["list"][0]["token"], json!("[REDACTED]"));
        assert_eq!(out["list"][1]["ok"], json!(true));
        assert_eq!(out["plain"], json!([1, "a", null]));
    }

    #[test]
    fn redact_replaces_non_string_secret_values_too() {
        // TS: nilai apa pun di kunci sensitif jadi "[REDACTED]".
        let out = redact(&json!({ "token": 12345, "key": true, "secret": null }));
        assert_eq!(out["token"], json!("[REDACTED]"));
        assert_eq!(out["key"], json!("[REDACTED]"));
        assert_eq!(out["secret"], json!("[REDACTED]"));
    }

    #[test]
    fn all_events_serialize_to_exact_strings() {
        assert_eq!(AuditEvent::all().len(), 52);
        for ev in AuditEvent::all() {
            let serialized = serde_json::to_string(ev).unwrap();
            assert_eq!(serialized, format!("\"{}\"", ev.as_str()), "{ev:?}");
        }
        // Spot-check beberapa nama yang rawan salah ketik.
        assert_eq!(AuditEvent::ToolBlockedOutOfScope.as_str(), "tool.blocked_out_of_scope");
        assert_eq!(AuditEvent::HackeroneImportFailed.as_str(), "hackerone.import_failed");
        assert_eq!(AuditEvent::ScheduleLoadFailed.as_str(), "schedule.load_failed");
        assert_eq!(AuditEvent::KeySaveFailed.as_str(), "key.save_failed");
    }

    #[test]
    fn now_iso_looks_like_js_to_iso_string() {
        let ts = now_iso();
        // "2026-12-06T13:34:38.123Z" — panjang 24, diakhiri Z.
        assert_eq!(ts.len(), 24, "{ts}");
        assert!(ts.ends_with('Z'), "{ts}");
        assert_eq!(&ts[10..11], "T");
        assert_eq!(&ts[13..14], ":");
        assert_eq!(&ts[19..20], ".");
    }

    #[test]
    fn audit_writes_one_parseable_jsonl_line_with_redaction() {
        let dir = temp_user_data();
        audit(
            &dir,
            AuditEvent::KeySaved,
            &json!({ "provider": "gemini", "apiKey": "sk-rahasia" }),
        );
        let content = fs::read_to_string(dir.join("logs").join("audit.log")).unwrap();
        assert_eq!(content.lines().count(), 1);
        let entry: serde_json::Value = serde_json::from_str(content.trim()).unwrap();
        assert_eq!(entry["event"], json!("key.saved"));
        assert_eq!(entry["detail"]["provider"], json!("gemini"));
        assert_eq!(entry["detail"]["apiKey"], json!("[REDACTED]"));
        assert!(entry["ts"].as_str().unwrap().ends_with('Z'));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn audit_appends_multiple_entries_in_order() {
        let dir = temp_user_data();
        audit(&dir, AuditEvent::AppStart, &empty_detail());
        audit(&dir, AuditEvent::BossCommand, &json!({ "command": "pindai" }));
        audit(&dir, AuditEvent::Error, &json!({ "message": "x" }));
        let content = fs::read_to_string(dir.join("logs").join("audit.log")).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].contains("\"app.start\""));
        assert!(lines[1].contains("\"boss.command\""));
        assert!(lines[2].contains("\"error\""));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn audit_never_panics_on_unwritable_location() {
        // userData adalah file, bukan direktori → mkdir + tulis gagal.
        // audit() harus kembali normal tanpa panic.
        let dir = temp_user_data();
        let file_as_dir = dir.join("bukan-direktori");
        fs::write(&file_as_dir, "x").unwrap();
        audit(&file_as_dir, AuditEvent::AppStart, &empty_detail());
        audit(&file_as_dir, AuditEvent::Error, &json!({ "token": "rahasia" }));
        let _ = fs::remove_dir_all(&dir);
    }
}
