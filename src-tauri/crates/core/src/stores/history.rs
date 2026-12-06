//! Store riwayat scan — port `electron/scanHistory.ts`.
//!
//! File `<userData>/scans.json`, mode 0600, maks 100 entri (terlama
//! dibuang), `reportMarkdown` dipotong ke 20.000 karakter.
//! Tipe record dipakai ulang dari `pipeline::ScanRecord` supaya tidak
//! ada duplikasi definisi; field JSON-nya sama dengan yang ditulis
//! Electron (camelCase), jadi file `scans.json` lama tetap bisa dibaca.
//!
//! Perbedaan yang didokumentasikan vs TS: `load_history` memvalidasi
//! isi lewat Deserialize — entri yang strukturnya rusak membuat seluruh
//! file ditolak (`history.invalidJson`), sedangkan TS meng-cast begitu
//! saja. Fail closed lebih aman daripada menampilkan riwayat rusak.

use crate::pipeline::{ScanRecord, ScanRecorder};
use crate::tools::{trunc, ToolError};
use std::fs;
use std::path::{Path, PathBuf};

pub const SCAN_HISTORY_FILENAME: &str = "scans.json";
pub const MAX_HISTORY_RECORDS: usize = 100;
pub const MAX_REPORT_CHARS: usize = 20_000;

pub fn scan_history_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join(SCAN_HISTORY_FILENAME)
}

fn trim_record(record: &ScanRecord) -> ScanRecord {
    let mut r = record.clone();
    r.report_markdown = trunc(&r.report_markdown, MAX_REPORT_CHARS);
    r
}

/// Muat riwayat dari disk. File hilang → daftar kosong.
pub fn load_history(user_data_dir: &Path) -> Result<Vec<ScanRecord>, ToolError> {
    match fs::read_to_string(scan_history_path(user_data_dir)) {
        Ok(raw) => {
            let parsed: serde_json::Value =
                serde_json::from_str(&raw).map_err(|_| ToolError::new("history.invalidJson"))?;
            match parsed.as_array() {
                Some(arr) => arr
                    .iter()
                    .map(|v| {
                        serde_json::from_value(v.clone())
                            .map_err(|_| ToolError::new("history.invalidJson"))
                    })
                    .collect(),
                None => Err(ToolError::new("history.notArray")),
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(ToolError::with(
            "history.unreadable",
            "detail",
            e.to_string(),
        )),
    }
}

fn write_history(user_data_dir: &Path, records: &[ScanRecord]) -> Result<(), ToolError> {
    let contents = serde_json::to_string_pretty(records)
        .map_err(|_| ToolError::new("history.invalidJson"))?
        + "\n";
    super::write_file_0600(&scan_history_path(user_data_dir), &contents)
        .map_err(|e| ToolError::with("history.saveFailed", "detail", e.to_string()))
}

/// Tambah satu entri (terbaru di depan); entri terlama dibuang bila > 100.
pub fn append_scan(
    user_data_dir: &Path,
    record: &ScanRecord,
) -> Result<Vec<ScanRecord>, ToolError> {
    let mut records = load_history(user_data_dir)?;
    records.insert(0, trim_record(record));
    records.truncate(MAX_HISTORY_RECORDS);
    write_history(user_data_dir, &records)?;
    Ok(records)
}

/// Ganti seluruh riwayat dengan daftar yang sudah divalidasi (dipakai
/// pulihkan cadangan).
pub fn save_history(
    user_data_dir: &Path,
    records: &[ScanRecord],
) -> Result<Vec<ScanRecord>, ToolError> {
    let kept: Vec<ScanRecord> = records
        .iter()
        .map(trim_record)
        .take(MAX_HISTORY_RECORDS)
        .collect();
    write_history(user_data_dir, &kept)?;
    Ok(kept)
}

pub fn delete_scan(user_data_dir: &Path, id: &str) -> Result<Vec<ScanRecord>, ToolError> {
    let records = load_history(user_data_dir)?;
    let kept: Vec<ScanRecord> = records.into_iter().filter(|r| r.id != id).collect();
    write_history(user_data_dir, &kept)?;
    Ok(kept)
}

/// Perekam riwayat berbasis file — implementasi nyata trait
/// `ScanRecorder` (T6) untuk pipeline di app crate.
pub struct FileScanRecorder {
    user_data_dir: PathBuf,
}

impl FileScanRecorder {
    pub fn new(user_data_dir: &Path) -> Self {
        FileScanRecorder {
            user_data_dir: user_data_dir.to_path_buf(),
        }
    }
}

impl ScanRecorder for FileScanRecorder {
    fn record(&mut self, record: &ScanRecord) -> Result<(), String> {
        append_scan(&self.user_data_dir, record)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{Confidence, PlanSource, Severity};
    use crate::pipeline::{ScanStepSummary, SlimFinding};
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn tmpdir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("bountyswarm-t7-hist-{n}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_record(id: &str) -> ScanRecord {
        ScanRecord {
            id: id.to_string(),
            created_at: 1700000000000,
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

    #[test]
    fn load_missing_file_returns_empty() {
        let dir = tmpdir();
        assert!(load_history(&dir).unwrap().is_empty());
    }

    #[test]
    fn append_prepends_and_trims_report() {
        let dir = tmpdir();
        let mut r1 = sample_record("a");
        r1.report_markdown = "x".repeat(MAX_REPORT_CHARS + 500);
        let kept = append_scan(&dir, &r1).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].report_markdown.chars().count(), MAX_REPORT_CHARS);
        let kept = append_scan(&dir, &sample_record("b")).unwrap();
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].id, "b");
        assert_eq!(kept[1].id, "a");
        assert_eq!(load_history(&dir).unwrap().len(), 2);
    }

    #[test]
    fn append_caps_at_100() {
        let dir = tmpdir();
        for i in 0..105 {
            append_scan(&dir, &sample_record(&format!("r{i}"))).unwrap();
        }
        let records = load_history(&dir).unwrap();
        assert_eq!(records.len(), MAX_HISTORY_RECORDS);
        assert_eq!(records[0].id, "r104");
        assert_eq!(records[99].id, "r5");
    }

    #[test]
    fn delete_scan_removes_only_matching_id() {
        let dir = tmpdir();
        append_scan(&dir, &sample_record("a")).unwrap();
        append_scan(&dir, &sample_record("b")).unwrap();
        let kept = delete_scan(&dir, "a").unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "b");
        // Hapus id yang tidak ada: daftar tidak berubah.
        assert_eq!(delete_scan(&dir, "tidak-ada").unwrap().len(), 1);
    }

    #[test]
    fn load_invalid_json_and_not_array() {
        let dir = tmpdir();
        fs::write(scan_history_path(&dir), "{ rusak").unwrap();
        assert_eq!(load_history(&dir).unwrap_err().code, "history.invalidJson");
        fs::write(scan_history_path(&dir), r#"{"bukan": "array"}"#).unwrap();
        assert_eq!(load_history(&dir).unwrap_err().code, "history.notArray");
    }

    #[test]
    fn file_scan_recorder_implements_trait() {
        let dir = tmpdir();
        let mut recorder = FileScanRecorder::new(&dir);
        recorder.record(&sample_record("x")).unwrap();
        assert_eq!(load_history(&dir).unwrap().len(), 1);
    }

    #[test]
    fn save_history_trims_and_caps() {
        // save_history memotong report + membatasi 100 entri (paritas TS).
        let dir = tmpdir();
        let records: Vec<ScanRecord> = (0..105)
            .map(|i| {
                let mut r = sample_record(&format!("r{i}"));
                r.report_markdown = "y".repeat(MAX_REPORT_CHARS + 100);
                r
            })
            .collect();
        let kept = save_history(&dir, &records).unwrap();
        assert_eq!(kept.len(), MAX_HISTORY_RECORDS);
        assert_eq!(kept[0].id, "r0");
        assert_eq!(kept[99].id, "r99");
        assert_eq!(kept[0].report_markdown.chars().count(), MAX_REPORT_CHARS);
        assert_eq!(load_history(&dir).unwrap().len(), MAX_HISTORY_RECORDS);
    }

    #[test]
    fn append_scan_file_is_mode_0600() {
        let dir = tmpdir();
        append_scan(&dir, &sample_record("a")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(scan_history_path(&dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn electron_written_file_reads_back() {
        // File scans.json yang ditulis Electron (camelCase, scheduleId
        // null eksplisit) harus bisa dibaca core.
        let dir = tmpdir();
        fs::write(
            scan_history_path(&dir),
            r##"[{"id":"e1","createdAt":1700000000000,"target":"localhost","program":null,"scheduleId":null,"source":"llm","steps":[],"findings":[],"discarded":[],"reportMarkdown":"# x"}]"##,
        )
        .unwrap();
        let records = load_history(&dir).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].source, PlanSource::Llm);
    }
}
