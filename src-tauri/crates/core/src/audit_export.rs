//! Ekspor audit log — port setia `src/security/auditExport.ts`.
//!
//! Log audit tersimpan sebagai JSON lines (`{ts, event, detail}`).
//! Dua format ekspor:
//! - JSONL: satu baris JSON per kejadian (salinan paling setia).
//! - CSV: kolom ts,event,detail (detail = JSON dalam satu field) —
//!   enak dibuka di spreadsheet.

use crate::backup::AuditLine;
use crate::csv_export::escape_csv_field;
use chrono::{DateTime, Local};

/// Format ekspor audit log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditExportFormat {
    Jsonl,
    Csv,
}

impl AuditExportFormat {
    /// Ekstensi file untuk format ini (`jsonl` | `csv`).
    pub fn extension(self) -> &'static str {
        match self {
            AuditExportFormat::Jsonl => "jsonl",
            AuditExportFormat::Csv => "csv",
        }
    }
}

pub const AUDIT_CSV_HEADERS: [&str; 3] = ["ts", "event", "detail"];

/// Satu baris JSON per kejadian, diakhiri newline. Kosong → `""`.
pub fn audit_log_to_jsonl(lines: &[AuditLine]) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for line in lines {
        match serde_json::to_string(line) {
            Ok(s) => {
                out.push_str(&s);
                out.push('\n');
            }
            Err(_) => continue,
        }
    }
    out
}

/// CSV RFC 4180: header + satu baris per kejadian.
/// `detail` = JSON dalam satu field (`{}` bila tidak ada).
pub fn audit_log_to_csv(lines: &[AuditLine]) -> String {
    let mut rows: Vec<String> = vec![AUDIT_CSV_HEADERS.join(",")];
    for line in lines {
        let detail = match &line.detail {
            Some(v) => serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()),
            None => "{}".to_string(),
        };
        let fields = [
            escape_csv_field(&line.ts),
            escape_csv_field(&line.event),
            escape_csv_field(&detail),
        ];
        rows.push(fields.join(","));
    }
    rows.join("\n") + "\n"
}

/// Ekspor ke format yang diminta (JSONL default di TS untuk
/// format selain 'csv').
pub fn audit_log_to_format(lines: &[AuditLine], format: AuditExportFormat) -> String {
    match format {
        AuditExportFormat::Csv => audit_log_to_csv(lines),
        AuditExportFormat::Jsonl => audit_log_to_jsonl(lines),
    }
}

/// Nama file default: bountyswarm-audit-YYYY-MM-DD.jsonl|.csv
/// (tanggal lokal, sama seperti TS).
pub fn audit_log_filename(now: DateTime<Local>, format: AuditExportFormat) -> String {
    format!(
        "bountyswarm-audit-{}.{}",
        now.format("%Y-%m-%d"),
        format.extension()
    )
}

/// Ringkasan untuk UI: jumlah baris + rentang waktu
/// (`None` bila kosong).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditLogInfo {
    pub lines: usize,
    pub first_ts: Option<String>,
    pub last_ts: Option<String>,
}

pub fn audit_log_info(lines: &[AuditLine]) -> AuditLogInfo {
    if lines.is_empty() {
        return AuditLogInfo {
            lines: 0,
            first_ts: None,
            last_ts: None,
        };
    }
    AuditLogInfo {
        lines: lines.len(),
        first_ts: Some(lines[0].ts.clone()),
        last_ts: Some(lines[lines.len() - 1].ts.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;

    fn sample_lines() -> Vec<AuditLine> {
        vec![
            AuditLine {
                ts: "2026-12-06T10:00:00.000Z".to_string(),
                event: "app.start".to_string(),
                detail: None,
            },
            AuditLine {
                ts: "2026-12-06T10:01:00.000Z".to_string(),
                event: "scan.recorded".to_string(),
                detail: Some(json!({"target": "localhost", "count": 2})),
            },
        ]
    }

    #[test]
    fn jsonl_one_line_per_event_with_trailing_newline() {
        let out = audit_log_to_jsonl(&sample_lines());
        assert_eq!(
            out,
            "{\"ts\":\"2026-12-06T10:00:00.000Z\",\"event\":\"app.start\"}\n\
             {\"ts\":\"2026-12-06T10:01:00.000Z\",\"event\":\"scan.recorded\",\"detail\":{\"count\":2,\"target\":\"localhost\"}}\n"
        );
        assert_eq!(audit_log_to_jsonl(&[]), "");
    }

    #[test]
    fn jsonl_detail_none_omits_detail_key() {
        // Paritas TS: JSON.stringify({ts, event, detail: undefined})
        // menghilangkan kunci detail.
        let out = audit_log_to_jsonl(&[AuditLine {
            ts: "t".to_string(),
            event: "e".to_string(),
            detail: None,
        }]);
        assert_eq!(out, "{\"ts\":\"t\",\"event\":\"e\"}\n");
    }

    #[test]
    fn csv_header_detail_json_and_quoting() {
        let lines = vec![
            AuditLine {
                ts: "2026-12-06T10:00:00.000Z".to_string(),
                event: "app.start".to_string(),
                detail: None,
            },
            AuditLine {
                ts: "2026-12-06T10:01:00.000Z".to_string(),
                event: "key.saved".to_string(),
                detail: Some(json!({"provider": "gemini", "note": "a,b \"c\""})),
            },
        ];
        let out = audit_log_to_csv(&lines);
        let rows: Vec<&str> = out.trim_end().split('\n').collect();
        assert_eq!(rows[0], "ts,event,detail");
        assert_eq!(rows[1], "2026-12-06T10:00:00.000Z,app.start,{}");
        // detail JSON mengandung koma + kutip → field dibungkus "...",
        // kutip digandakan (RFC 4180). JSON-nya sendiri memakai \"
        // untuk kutip (seperti JSON.stringify di TS).
        let detail_json = "{\"note\":\"a,b \\\"c\\\"\",\"provider\":\"gemini\"}";
        let expected_row = format!(
            "2026-12-06T10:01:00.000Z,key.saved,{}",
            escape_csv_field(detail_json)
        );
        assert_eq!(rows[2], expected_row);
        assert_eq!(audit_log_to_csv(&[]), "ts,event,detail\n");
    }

    #[test]
    fn to_format_dispatches_by_format() {
        let lines = sample_lines();
        assert_eq!(
            audit_log_to_format(&lines, AuditExportFormat::Jsonl),
            audit_log_to_jsonl(&lines)
        );
        assert_eq!(
            audit_log_to_format(&lines, AuditExportFormat::Csv),
            audit_log_to_csv(&lines)
        );
    }

    #[test]
    fn filename_per_format() {
        let dt = Local
            .with_ymd_and_hms(2026, 12, 6, 10, 0, 0)
            .single()
            .unwrap();
        assert_eq!(
            audit_log_filename(dt, AuditExportFormat::Jsonl),
            "bountyswarm-audit-2026-12-06.jsonl"
        );
        assert_eq!(
            audit_log_filename(dt, AuditExportFormat::Csv),
            "bountyswarm-audit-2026-12-06.csv"
        );
    }

    #[test]
    fn info_empty_and_ranged() {
        assert_eq!(
            audit_log_info(&[]),
            AuditLogInfo {
                lines: 0,
                first_ts: None,
                last_ts: None
            }
        );
        let info = audit_log_info(&sample_lines());
        assert_eq!(info.lines, 2);
        assert_eq!(info.first_ts.as_deref(), Some("2026-12-06T10:00:00.000Z"));
        assert_eq!(info.last_ts.as_deref(), Some("2026-12-06T10:01:00.000Z"));
    }
}
