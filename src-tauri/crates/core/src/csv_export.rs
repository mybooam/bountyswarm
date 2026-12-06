//! Ekspor riwayat scan ke CSV — port setia `src/history/csvExport.ts`.
//!
//! Satu baris per temuan (kind=finding) dan per temuan yang disaring
//! (kind=discarded, dengan alasan); scan tanpa temuan apa pun tetap
//! muncul satu baris dengan kolom temuan kosong. Kolom tanggal memakai
//! ISO 8601 agar bisa diurutkan di spreadsheet. Quoting mengikuti
//! RFC 4180: field berisi koma, kutip, atau newline dibungkus "..."
//! dengan kutip digandakan.

use crate::agents::{Confidence, Severity};
use crate::pipeline::ScanRecord;
use chrono::{DateTime, Local, TimeZone, Utc};

/// Header CSV — 14 kolom, urutan sama persis dengan TS.
pub const CSV_HEADERS: [&str; 14] = [
    "scan_id",
    "tanggal",
    "target",
    "program",
    "terjadwal",
    "sumber",
    "tool",
    "target_langkah",
    "status_langkah",
    "jenis",
    "temuan",
    "severity",
    "confidence",
    "alasan_disaring",
];

/// Escape satu field mengikuti RFC 4180 (sama dengan TS
/// `escapeCsvField`): field berisi koma, kutip, atau newline
/// dibungkus `"..."` dengan kutip digandakan.
pub fn escape_csv_field(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn row(values: &[String]) -> String {
    values
        .iter()
        .map(|v| escape_csv_field(v))
        .collect::<Vec<_>>()
        .join(",")
}

/// Tanggal ISO 8601 UTC ala `new Date(ms).toISOString()` di JS
/// (`2026-12-06T13:34:38.123Z`).
fn iso_date(ms: i64) -> String {
    match Utc.timestamp_millis_opt(ms).single() {
        Some(dt) => dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
        None => "1970-01-01T00:00:00.000Z".to_string(),
    }
}

fn severity_str(s: Severity) -> &'static str {
    s.as_str()
}

fn confidence_str(c: Confidence) -> &'static str {
    c.as_str()
}

/// Riwayat scan → CSV (header + baris-baris), diakhiri newline.
/// Langkah pertama dipakai sebagai konteks baris (tool scan utama).
pub fn history_to_csv(history: &[ScanRecord]) -> String {
    let mut lines: Vec<String> = vec![CSV_HEADERS.join(",")];
    for record in history {
        let date = iso_date(record.created_at);
        let program = record.program.clone().unwrap_or_default();
        let scheduled = if record.schedule_id.is_some() {
            "ya"
        } else {
            "tidak"
        };
        let source = match record.source {
            crate::agents::PlanSource::Llm => "llm",
            crate::agents::PlanSource::TemplateFallback => "template-fallback",
        };
        let (tool, step_target, step_status) = match record.steps.first() {
            Some(s) => (s.tool.clone(), s.target.clone(), s.status.clone()),
            None => (String::new(), String::new(), String::new()),
        };
        let base: Vec<String> = vec![
            record.id.clone(),
            date,
            record.target.clone(),
            program,
            scheduled.to_string(),
            source.to_string(),
            tool,
            step_target,
            step_status,
        ];
        let mut items: Vec<(String, String, String, String, String)> = Vec::new();
        for f in &record.findings {
            items.push((
                "finding".to_string(),
                f.title.clone(),
                severity_str(f.severity).to_string(),
                confidence_str(f.confidence).to_string(),
                String::new(),
            ));
        }
        for d in &record.discarded {
            items.push((
                "discarded".to_string(),
                d.title.clone(),
                String::new(),
                String::new(),
                d.reason.clone(),
            ));
        }
        if items.is_empty() {
            let mut full = base.clone();
            full.extend(std::iter::repeat_n(String::new(), 5));
            lines.push(row(&full));
            continue;
        }
        for (kind, title, severity, confidence, reason) in items {
            let mut full = base.clone();
            full.push(kind);
            full.push(title);
            full.push(severity);
            full.push(confidence);
            full.push(reason);
            lines.push(row(&full));
        }
    }
    lines.join("\n") + "\n"
}

/// Nama file default: bountyswarm-riwayat-YYYY-MM-DD.csv
/// (tanggal lokal, sama seperti TS).
pub fn csv_filename(now: DateTime<Local>) -> String {
    format!("bountyswarm-riwayat-{}.csv", now.format("%Y-%m-%d"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{Confidence, DiscardedFinding, PlanSource, Severity};
    use crate::pipeline::{ScanRecord, ScanStepSummary, SlimFinding};

    fn record(id: &str) -> ScanRecord {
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
            findings: vec![],
            discarded: vec![],
            report_markdown: "# Laporan".to_string(),
        }
    }

    #[test]
    fn escape_csv_field_rfc4180() {
        assert_eq!(escape_csv_field("biasa"), "biasa");
        assert_eq!(escape_csv_field("a,b"), "\"a,b\"");
        assert_eq!(escape_csv_field("kata \"kutip\""), "\"kata \"\"kutip\"\"\"");
        assert_eq!(escape_csv_field("baris1\nbaris2"), "\"baris1\nbaris2\"");
        assert_eq!(escape_csv_field("a\rb"), "\"a\rb\"");
        assert_eq!(escape_csv_field(""), "");
        // Koma + kutip sekaligus: bungkus sekali, kutip digandakan.
        assert_eq!(escape_csv_field("a,\"b\""), "\"a,\"\"b\"\"\"");
    }

    #[test]
    fn history_to_csv_empty_history_is_header_only() {
        assert_eq!(history_to_csv(&[]), format!("{}\n", CSV_HEADERS.join(",")));
    }

    #[test]
    fn history_to_csv_scan_without_findings_is_one_empty_row() {
        let csv = history_to_csv(&[record("r1")]);
        let lines: Vec<&str> = csv.trim_end().split('\n').collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], CSV_HEADERS.join(","));
        // 2023-11-14T22:13:20.000Z untuk 1700000000000.
        assert_eq!(
            lines[1],
            "r1,2023-11-14T22:13:20.000Z,localhost,,tidak,llm,nmap,localhost,ok,,,,,"
        );
    }

    #[test]
    fn history_to_csv_findings_and_discarded_and_scheduled() {
        let mut r = record("r2");
        r.program = Some("acme".to_string());
        r.schedule_id = Some("sched-1".to_string());
        r.source = PlanSource::TemplateFallback;
        r.findings = vec![
            SlimFinding {
                title: "Port 22 terbuka".to_string(),
                severity: Severity::High,
                confidence: Confidence::High,
            },
            SlimFinding {
                title: "Header, \"aneh\"".to_string(),
                severity: Severity::Low,
                confidence: Confidence::Low,
            },
        ];
        r.discarded = vec![DiscardedFinding {
            title: "Temuan palsu".to_string(),
            reason: "di luar scope".to_string(),
        }];
        let csv = history_to_csv(&[r]);
        let lines: Vec<&str> = csv.trim_end().split('\n').collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[1].starts_with("r2,2023-11-14T22:13:20.000Z,localhost,acme,ya,template-fallback,nmap,localhost,ok,finding,Port 22 terbuka,high,high,"));
        assert!(lines[2].contains("finding,\"Header, \"\"aneh\"\"\",low,low,"));
        assert!(lines[3].ends_with("discarded,Temuan palsu,,,di luar scope"));
    }

    #[test]
    fn history_to_csv_scan_without_steps_has_empty_step_cols() {
        let mut r = record("r3");
        r.steps = vec![];
        let csv = history_to_csv(&[r]);
        let lines: Vec<&str> = csv.trim_end().split('\n').collect();
        assert_eq!(
            lines[1],
            "r3,2023-11-14T22:13:20.000Z,localhost,,tidak,llm,,,,,,,,"
        );
    }

    #[test]
    fn csv_filename_uses_local_date() {
        let dt = Local
            .with_ymd_and_hms(2026, 12, 6, 10, 0, 0)
            .single()
            .unwrap();
        assert_eq!(csv_filename(dt), "bountyswarm-riwayat-2026-12-06.csv");
    }
}
