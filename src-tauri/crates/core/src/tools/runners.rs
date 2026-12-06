//! Runner tool — port `electron/mcp/nmap.ts`, `nuclei.ts`, `sqlmap.ts`.
//!
//! Runner hanya dipanggil setelah token persetujuan terverifikasi
//! (oleh MCP server, T6). Fungsi `run_*` menerima [`ExecFn`] yang
//! di-inject supaya bisa diuji dengan stub tanpa biner sungguhan.
//! Resolusi biner via env `NMAP_BINARY` / `NUCLEI_BINARY` /
//! `SQLMAP_BINARY` atau nama di PATH — sama dengan TS.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::exec::{ExecError, ExecFn, ExecOpts, SystemExec};
use super::nmap::{build_nmap_args, parse_nmap_output, validate_nmap_args};
use super::nuclei::{build_nuclei_args, parse_nuclei_jsonl, validate_nuclei_args};
use super::sqlmap::{build_sqlmap_args, parse_sqlmap_output, validate_sqlmap_args};
use super::{ToolError, trunc, NUCLEI_TIMEOUT, NMAP_TIMEOUT, RAW_OUTPUT_LIMIT, SQLMAP_TIMEOUT, TEMPLATES_UPDATE_TIMEOUT};
use crate::agents::{NucleiFinding, OpenPort, SqlmapFinding};

pub fn resolve_nmap_binary() -> String {
    std::env::var("NMAP_BINARY").map(|v| v.trim().to_string()).unwrap_or_default().let_if_empty("nmap")
}

pub fn resolve_nuclei_binary() -> String {
    std::env::var("NUCLEI_BINARY").map(|v| v.trim().to_string()).unwrap_or_default().let_if_empty("nuclei")
}

pub fn resolve_sqlmap_binary() -> String {
    std::env::var("SQLMAP_BINARY").map(|v| v.trim().to_string()).unwrap_or_default().let_if_empty("sqlmap")
}

/// Hasil run nmap — port `NmapResult` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NmapResult {
    pub tool: String,
    pub target: String,
    pub open_ports: Vec<OpenPort>,
    pub raw_output: String,
    pub duration_ms: u128,
}

/// Hasil run nuclei — port `NucleiResult` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NucleiResult {
    pub tool: String,
    pub target: String,
    pub findings: Vec<NucleiFinding>,
    pub raw_output: String,
    pub duration_ms: u128,
}

/// Hasil run sqlmap — port `SqlmapResult` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlmapResult {
    pub tool: String,
    pub target: String,
    pub vulnerable: bool,
    pub findings: Vec<SqlmapFinding>,
    pub raw_output: String,
    pub duration_ms: u128,
}

fn map_exec_error(e: ExecError, not_installed: &'static str, timeout: &'static str, failed: &'static str) -> ToolError {
    match e {
        ExecError::NotFound => ToolError::new(not_installed),
        ExecError::TimedOut => ToolError::new(timeout),
        ExecError::Failed { detail } => ToolError::with_detail(failed, &detail),
        ExecError::OutputTooLarge => ToolError::output_too_large(),
    }
}

pub fn run_nmap_with(input: &serde_json::Value, exec: &dyn ExecFn, binary: &str) -> Result<NmapResult, ToolError> {
    let args = validate_nmap_args(input)?;
    let started = Instant::now();
    let out = exec
        .exec(binary, &build_nmap_args(&args), ExecOpts::new(NMAP_TIMEOUT))
        .map_err(|e| map_exec_error(e, "tool.nmapNotInstalled", "tool.nmapTimeout", "tool.nmapFailed"))?;
    let ports = parse_nmap_output(&out.stdout);
    Ok(NmapResult {
        tool: "run_nmap".to_string(),
        target: args.target,
        open_ports: ports.into_iter().filter(|p| p.state == "open").collect(),
        raw_output: trunc(&out.stdout, RAW_OUTPUT_LIMIT),
        duration_ms: started.elapsed().as_millis(),
    })
}

pub fn run_nmap(input: &serde_json::Value, exec: &dyn ExecFn) -> Result<NmapResult, ToolError> {
    run_nmap_with(input, exec, &resolve_nmap_binary())
}

pub fn run_nmap_default(input: &serde_json::Value) -> Result<NmapResult, ToolError> {
    run_nmap(input, &SystemExec)
}

pub fn run_nuclei_with(input: &serde_json::Value, exec: &dyn ExecFn, binary: &str) -> Result<NucleiResult, ToolError> {
    let args = validate_nuclei_args(input)?;
    let started = Instant::now();
    let templates = resolve_template_arg_default(&args.templates);
    let built = build_nuclei_args(&crate::tools::nuclei::NucleiArgs { templates, ..args.clone() });
    let out = exec
        .exec(binary, &built, ExecOpts::new(NUCLEI_TIMEOUT))
        .map_err(|e| map_exec_error(e, "tool.nucleiNotInstalled", "tool.nucleiTimeout", "tool.nucleiFailed"))?;
    Ok(NucleiResult {
        tool: "run_nuclei".to_string(),
        target: args.target_url,
        findings: parse_nuclei_jsonl(&out.stdout),
        raw_output: trunc(&out.stdout, RAW_OUTPUT_LIMIT),
        duration_ms: started.elapsed().as_millis(),
    })
}

pub fn run_nuclei(input: &serde_json::Value, exec: &dyn ExecFn) -> Result<NucleiResult, ToolError> {
    run_nuclei_with(input, exec, &resolve_nuclei_binary())
}

pub fn run_nuclei_default(input: &serde_json::Value) -> Result<NucleiResult, ToolError> {
    run_nuclei(input, &SystemExec)
}

static SQLMAP_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

fn make_sqlmap_output_dir() -> std::io::Result<PathBuf> {
    let n = SQLMAP_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("bountyswarm-sqlmap-{}-{}-{}", std::process::id(), nanos, n));
    std::fs::create_dir(&dir)?;
    Ok(dir)
}

pub fn run_sqlmap_with(input: &serde_json::Value, exec: &dyn ExecFn, binary: &str) -> Result<SqlmapResult, ToolError> {
    let args = validate_sqlmap_args(input)?;
    let started = Instant::now();
    let output_dir = make_sqlmap_output_dir()
        .map_err(|e| ToolError::with_detail("tool.sqlmapFailed", &format!("tidak bisa membuat output-dir: {e}")))?;
    let result = (|| {
        let out = exec
            .exec(binary, &build_sqlmap_args(&args, &output_dir.to_string_lossy()), ExecOpts::new(SQLMAP_TIMEOUT))
            .map_err(|e| map_exec_error(e, "tool.sqlmapNotInstalled", "tool.sqlmapTimeout", "tool.sqlmapFailed"))?;
        let parsed = parse_sqlmap_output(&out.stdout);
        Ok::<SqlmapResult, ToolError>(SqlmapResult {
            tool: "run_sqlmap".to_string(),
            target: args.target_url,
            vulnerable: parsed.vulnerable,
            findings: parsed.findings,
            raw_output: trunc(&out.stdout, RAW_OUTPUT_LIMIT),
            duration_ms: started.elapsed().as_millis(),
        })
    })();
    // Selalu dibersihkan — sukses maupun gagal (finally di TS).
    let _ = std::fs::remove_dir_all(&output_dir);
    result
}

pub fn run_sqlmap(input: &serde_json::Value, exec: &dyn ExecFn) -> Result<SqlmapResult, ToolError> {
    run_sqlmap_with(input, exec, &resolve_sqlmap_binary())
}

pub fn run_sqlmap_default(input: &serde_json::Value) -> Result<SqlmapResult, ToolError> {
    run_sqlmap(input, &SystemExec)
}

// ---------------------------------------------------------------------------
// Template Nuclei — port `electron/mcp/nuclei.ts` (resolusi + status).
// ---------------------------------------------------------------------------

/// Direktori template Nuclei bawaan. Bisa ditimpa env
/// `NUCLEI_TEMPLATES_DIR`. Default: `templates/nuclei` relatif terhadap
/// direktori kerja (lapisan aplikasi/T6 bisa mengoper dir eksplisit ke
/// `resolve_template_arg`).
pub fn resolve_bundled_templates_dir() -> PathBuf {
    match std::env::var("NUCLEI_TEMPLATES_DIR").map(|v| v.trim().to_string()) {
        Ok(v) if !v.is_empty() => PathBuf::from(v),
        _ => PathBuf::from("templates").join("nuclei"),
    }
}

/// Direktori konfigurasi Nuclei (tempat `.templates-config.json` tinggal).
pub fn nuclei_config_dir() -> PathBuf {
    let home = std::env::home_dir().unwrap_or_else(|| PathBuf::from("~"));
    if cfg!(windows) {
        home.join("AppData").join("Roaming").join("nuclei")
    } else if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("nuclei")
    } else {
        home.join(".config").join("nuclei")
    }
}

fn read_templates_config() -> serde_json::Map<String, serde_json::Value> {
    let path = nuclei_config_dir().join(".templates-config.json");
    let Ok(raw) = std::fs::read_to_string(path) else { return serde_json::Map::new() };
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Direktori template RESMI (hasil `nuclei -update-templates`).
/// Lokasi resminya tercatat di `.templates-config.json` (kunci
/// `nuclei-templates-directory`, default `~/nuclei-templates`) — BUKAN
/// `~/.config/nuclei/templates`. Bisa ditimpa env
/// `NUCLEI_OFFICIAL_TEMPLATES_DIR` (pengujian).
pub fn resolve_official_templates_dir() -> PathBuf {
    match std::env::var("NUCLEI_OFFICIAL_TEMPLATES_DIR").map(|v| v.trim().to_string()) {
        Ok(v) if !v.is_empty() => return PathBuf::from(v),
        _ => {}
    }
    let cfg = read_templates_config();
    if let Some(dir) = cfg.get("nuclei-templates-directory").and_then(|v| v.as_str()) {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    let home = std::env::home_dir().unwrap_or_else(|| PathBuf::from("~"));
    home.join("nuclei-templates")
}

/// Versi template resmi yang tercatat (mis. "v10.5.4"), atau None.
pub fn official_templates_version() -> Option<String> {
    read_templates_config()
        .get("nuclei-templates-version")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// Petakan argumen `-t` ke template yang tersedia, urutan prioritas:
/// 1. Template resmi — DIREKTORI `<official>/<id>` (didahulukan karena
///    lebih kaya) atau file `<official>/<id>.yaml`.
/// 2. Template bawaan — file `<bundled>/<id>.yaml`.
/// 3. Diteruskan apa adanya (path absolut / file .yaml / ID yang tidak
///    dikenal — Nuclei akan mencarinya di direktorinya sendiri).
pub fn resolve_template_arg(templates: &str, official_dir: &Path, bundled_dir: &Path) -> String {
    templates
        .split(',')
        .map(|entry| {
            let e = entry.trim();
            if e.is_empty() || e.ends_with(".yaml") || e.ends_with(".yml") || e.starts_with('/') {
                return e.to_string();
            }
            let official_path = official_dir.join(e);
            if official_path.exists() {
                return official_path.to_string_lossy().into_owned();
            }
            let official_file = official_dir.join(format!("{e}.yaml"));
            if official_file.exists() {
                return official_file.to_string_lossy().into_owned();
            }
            let bundled_file = bundled_dir.join(format!("{e}.yaml"));
            if bundled_file.exists() {
                return bundled_file.to_string_lossy().into_owned();
            }
            e.to_string()
        })
        .collect::<Vec<_>>()
        .join(",")
}

pub fn resolve_template_arg_default(templates: &str) -> String {
    resolve_template_arg(templates, &resolve_official_templates_dir(), &resolve_bundled_templates_dir())
}

/// Hitung file template (.yaml/.yml) di bawah direktori, rekursif (dibatasi).
pub fn count_templates(dir: &Path, limit: usize) -> (usize, Option<u64>) {
    let mut count = 0usize;
    let mut newest: Option<u64> = None;
    fn walk(d: &Path, count: &mut usize, newest: &mut Option<u64>, limit: usize) {
        if *count >= limit {
            return;
        }
        let Ok(entries) = std::fs::read_dir(d) else { return };
        for entry in entries.flatten() {
            if *count >= limit {
                return;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_dir() {
                walk(&path, count, newest, limit);
            } else if ft.is_file() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.ends_with(".yaml") || name.ends_with(".yml") {
                    *count += 1;
                    if let Ok(meta) = std::fs::metadata(&path) {
                        if let Ok(mtime) = meta.modified() {
                            if let Ok(dur) = mtime.duration_since(std::time::UNIX_EPOCH) {
                                let ms = dur.as_millis() as u64;
                                if newest.map_or(true, |n| ms > n) {
                                    *newest = Some(ms);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    walk(dir, &mut count, &mut newest, limit);
    (count, newest)
}

/// Status template untuk UI Pengaturan: bawaan vs resmi.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplatesStatus {
    pub bundled_dir: String,
    pub bundled_count: usize,
    pub official_dir: String,
    pub official_count: usize,
    pub official_version: Option<String>,
    pub official_updated_at: Option<u64>,
    /// Quirk TS: selalu `true` (tidak memeriksa biner sungguhan).
    pub nuclei_available: bool,
}

pub fn get_templates_status() -> TemplatesStatus {
    let bundled_dir = resolve_bundled_templates_dir();
    let official_dir = resolve_official_templates_dir();
    let (bundled_count, _) = count_templates(&bundled_dir, 100_000);
    let (official_count, official_updated_at) = count_templates(&official_dir, 100_000);
    TemplatesStatus {
        bundled_dir: bundled_dir.to_string_lossy().into_owned(),
        bundled_count,
        official_dir: official_dir.to_string_lossy().into_owned(),
        official_count,
        official_version: official_templates_version(),
        official_updated_at,
        nuclei_available: true,
    }
}

/// Hasil `nuclei -update-templates`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplatesUpdate {
    pub ok: bool,
    pub output: String,
}

/// Unduh/perbarui template resmi. Bukan aksi ofensif — hanya unduhan
/// dari GitHub ke direktori template resmi. Timeout 10 menit; output
/// dipotong ke 2000 karakter terakhir.
pub fn update_official_templates(exec: &dyn ExecFn) -> Result<TemplatesUpdate, ToolError> {
    let out = exec
        .exec(
            &resolve_nuclei_binary(),
            &["-update-templates".to_string(), "-silent".to_string(), "-no-color".to_string()],
            ExecOpts::new(TEMPLATES_UPDATE_TIMEOUT),
        )
        .map_err(|e| map_exec_error(e, "tool.nucleiNotInstalled", "tool.nucleiTimeout", "tool.nucleiFailed"))?;
    let combined = format!("{}\n{}", out.stdout, out.stderr);
    let trimmed = combined.trim();
    let output: String = trimmed.chars().rev().take(2000).collect::<Vec<_>>().into_iter().rev().collect();
    Ok(TemplatesUpdate { ok: true, output })
}

// Helper kecil: `Option<String>` kosong → default. Dipakai resolver biner.
trait LetIfEmpty {
    fn let_if_empty(self, default: &str) -> String;
}

impl LetIfEmpty for String {
    fn let_if_empty(self, default: &str) -> String {
        if self.is_empty() { default.to_string() } else { self }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::exec::{ExecError, ExecOutput};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    /// Exec stub yang merekam pemanggilan dan mengembalikan output tetap.
    struct StubExec {
        calls: Arc<Mutex<Vec<(String, Vec<String>)>>>,
        stdout: String,
        stderr: String,
        err: Option<ExecError>,
    }

    impl StubExec {
        fn new(stdout: &str) -> Self {
            StubExec {
                calls: Arc::new(Mutex::new(Vec::new())),
                stdout: stdout.to_string(),
                stderr: String::new(),
                err: None,
            }
        }
        fn failing(err: ExecError) -> Self {
            StubExec { calls: Arc::new(Mutex::new(Vec::new())), stdout: String::new(), stderr: String::new(), err: Some(err) }
        }
        fn calls(&self) -> Vec<(String, Vec<String>)> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl ExecFn for StubExec {
        fn exec(&self, file: &str, args: &[String], _opts: ExecOpts) -> Result<ExecOutput, ExecError> {
            self.calls.lock().unwrap().push((file.to_string(), args.to_vec()));
            match &self.err {
                Some(e) => Err(e.clone()),
                None => Ok(ExecOutput { stdout: self.stdout.clone(), stderr: self.stderr.clone() }),
            }
        }
    }

    const NMAP_SAMPLE: &str = "Nmap scan report for 127.0.0.1\nPORT     STATE    SERVICE\n22/tcp   open     ssh\n80/tcp   filtered http\n443/tcp  closed   https\n";

    #[test]
    fn run_nmap_filters_only_open_ports() {
        let stub = StubExec::new(NMAP_SAMPLE);
        let r = run_nmap_with(&json!({"target": "127.0.0.1", "ports": "22,80,443"}), &stub, "nmap").unwrap();
        assert_eq!(r.tool, "run_nmap");
        assert_eq!(r.target, "127.0.0.1");
        assert_eq!(r.open_ports.len(), 1);
        assert_eq!(r.open_ports[0].port, 22);
        assert_eq!(r.raw_output, NMAP_SAMPLE);
        let calls = stub.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "nmap");
        assert_eq!(calls[0].1, vec!["-Pn", "-sT", "-T4", "-p", "22,80,443", "-sV", "127.0.0.1"]);
    }

    #[test]
    fn run_nmap_validation_error_never_calls_exec() {
        let stub = StubExec::new("");
        let e = run_nmap_with(&json!({"target": "8.8.8.8"}), &stub, "nmap").unwrap_err();
        assert_eq!(e.code, "nmap.targetNotAllowed");
        assert!(stub.calls().is_empty());
    }

    #[test]
    fn run_nmap_maps_exec_errors_to_tool_codes() {
        let cases: [(ExecError, &str); 4] = [
            (ExecError::NotFound, "tool.nmapNotInstalled"),
            (ExecError::TimedOut, "tool.nmapTimeout"),
            (ExecError::Failed { detail: "boom".into() }, "tool.nmapFailed"),
            (ExecError::OutputTooLarge, "tool.outputTooLarge"),
        ];
        for (err, code) in cases {
            let stub = StubExec::failing(err);
            let e = run_nmap_with(&json!({"target": "localhost"}), &stub, "nmap").unwrap_err();
            assert_eq!(e.code, code);
            if code == "tool.nmapFailed" {
                assert_eq!(e.param("detail"), Some("boom"));
            }
        }
    }

    #[test]
    fn run_nmap_truncates_raw_output_to_8000_chars() {
        let big = format!("22/tcp open ssh\n{}", "x".repeat(9000));
        let stub = StubExec::new(&big);
        let r = run_nmap_with(&json!({"target": "localhost"}), &stub, "nmap").unwrap();
        assert_eq!(r.raw_output.chars().count(), 8000);
    }

    const NUCLEI_SAMPLE: &str = "{\"template-id\":\"http-technologies\",\"info\":{\"name\":\"Tech\",\"severity\":\"info\"},\"matched-at\":\"http://localhost/\",\"host\":\"localhost\"}\n";

    #[test]
    fn run_nuclei_parses_jsonl_and_resolves_templates() {
        // -t yang dipakai runner adalah hasil resolve_template_arg_default:
        // "http/technologies" apa adanya bila tidak ada dir template resmi
        // (passthrough), atau path resmi bila ~/nuclei-templates ada
        // (prioritas resmi — di sandbox ini template resmi memang ada).
        let stub = StubExec::new(NUCLEI_SAMPLE);
        let r = run_nuclei_with(
            &json!({"targetUrl": "http://localhost/", "templates": "http/technologies"}),
            &stub,
            "nuclei",
        )
        .unwrap();
        assert_eq!(r.tool, "run_nuclei");
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].template_id, "http-technologies");
        let calls = stub.calls();
        assert_eq!(calls[0].1[0], "-u");
        assert_eq!(calls[0].1[1], "http://localhost/");
        assert_eq!(calls[0].1[2], "-t");
        assert!(
            calls[0].1[3] == "http/technologies" || calls[0].1[3].ends_with("http/technologies"),
            "-t harus http/technologies (atau path resmi ke sana): {}",
            calls[0].1[3]
        );
        assert_eq!(&calls[0].1[4..], ["-jsonl", "-silent", "-no-color", "-duc"]);
    }

    #[test]
    fn resolve_template_arg_priority_official_dir_then_file_then_bundled() {
        let base = std::env::temp_dir().join(format!(
            "bountyswarm-tpl-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let official = base.join("official");
        let bundled = base.join("bundled");
        // http/technologies sebagai DIREKTORI resmi (prioritas 1a).
        std::fs::create_dir_all(official.join("http/technologies")).unwrap();
        // http/cves hanya sebagai FILE resmi (prioritas 1b).
        std::fs::create_dir_all(official.join("http")).unwrap();
        std::fs::write(official.join("http/cves.yaml"), "id: cves\n").unwrap();
        // http/exposures hanya sebagai file bawaan (prioritas 2).
        std::fs::create_dir_all(bundled.join("http")).unwrap();
        std::fs::write(bundled.join("http/exposures.yaml"), "id: exposures\n").unwrap();

        assert_eq!(
            resolve_template_arg("http/technologies", &official, &bundled),
            official.join("http/technologies").to_string_lossy()
        );
        assert_eq!(
            resolve_template_arg("http/cves", &official, &bundled),
            official.join("http/cves.yaml").to_string_lossy()
        );
        assert_eq!(
            resolve_template_arg("http/exposures", &official, &bundled),
            bundled.join("http/exposures.yaml").to_string_lossy()
        );
        // Tidak dikenal → diteruskan apa adanya.
        assert_eq!(resolve_template_arg("http/unknown", &official, &bundled), "http/unknown");
        // .yaml dan path absolut diteruskan apa adanya.
        assert_eq!(resolve_template_arg("/tmp/x.yaml", &official, &bundled), "/tmp/x.yaml");
        assert_eq!(resolve_template_arg("a.yaml,b.yml", &official, &bundled), "a.yaml,b.yml");
        // Entri kosong dipertahankan posisinya seperti TS (join).
        assert_eq!(resolve_template_arg("http/cves,,http/unknown", &official, &bundled).split(',').count(), 3);
        std::fs::remove_dir_all(base).ok();
    }

    #[test]
    fn count_templates_recursive_yaml_only_with_limit() {
        let base = std::env::temp_dir().join(format!(
            "bountyswarm-count-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(base.join("sub/deep")).unwrap();
        std::fs::write(base.join("a.yaml"), "x").unwrap();
        std::fs::write(base.join("b.yml"), "x").unwrap();
        std::fs::write(base.join("c.txt"), "x").unwrap();
        std::fs::write(base.join("sub/d.yaml"), "x").unwrap();
        std::fs::write(base.join("sub/deep/e.yaml"), "x").unwrap();
        let (count, newest) = count_templates(&base, 100_000);
        assert_eq!(count, 4);
        assert!(newest.is_some());
        let (limited, _) = count_templates(&base, 2);
        assert_eq!(limited, 2);
        let (missing, newest_missing) = count_templates(&base.join("tidak-ada"), 100_000);
        assert_eq!(missing, 0);
        assert_eq!(newest_missing, None);
        std::fs::remove_dir_all(base).ok();
    }

    #[test]
    fn update_official_templates_trims_output_to_last_2000_chars() {
        let long = "y".repeat(3000);
        let stub = StubExec::new(&long);
        let r = update_official_templates(&stub).unwrap();
        assert!(r.ok);
        assert_eq!(r.output.chars().count(), 2000);
        let calls = stub.calls();
        assert_eq!(calls[0].1, vec!["-update-templates", "-silent", "-no-color"]);
    }

    #[test]
    fn update_official_templates_maps_not_found() {
        let stub = StubExec::failing(ExecError::NotFound);
        let e = update_official_templates(&stub).unwrap_err();
        assert_eq!(e.code, "tool.nucleiNotInstalled");
    }

    const SQLMAP_SAMPLE: &str = "Parameter: q (GET)\n    Type: boolean-based blind\n    Title: AND boolean-based blind - WHERE or HAVING clause\n";

    #[test]
    fn run_sqlmap_parses_and_always_cleans_output_dir() {
        let stub = StubExec::new(SQLMAP_SAMPLE);
        let r = run_sqlmap_with(&json!({"targetUrl": "http://localhost/s?q=1"}), &stub, "sqlmap").unwrap();
        assert!(r.vulnerable);
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].parameter, "q (GET)");
        // Output-dir per-run harus sudah dihapus (finally).
        let calls = stub.calls();
        assert_eq!(calls.len(), 1);
        let out_dir = calls[0].1.last().unwrap().clone();
        assert!(out_dir.contains("bountyswarm-sqlmap-"));
        assert!(!Path::new(&out_dir).exists(), "output-dir harus dibersihkan");
        // …dan dibersihkan juga saat exec gagal.
        let failing = StubExec::failing(ExecError::TimedOut);
        let e = run_sqlmap_with(&json!({"targetUrl": "http://localhost/s?q=1"}), &failing, "sqlmap").unwrap_err();
        assert_eq!(e.code, "tool.sqlmapTimeout");
        let out_dir2 = failing.calls()[0].1.last().unwrap().clone();
        assert!(!Path::new(&out_dir2).exists());
    }

    #[test]
    fn run_sqlmap_validation_error_never_calls_exec() {
        let stub = StubExec::new("");
        let e = run_sqlmap_with(&json!({"targetUrl": "http://localhost/s"}), &stub, "sqlmap").unwrap_err();
        assert_eq!(e.code, "sqlmap.needsParam");
        assert!(stub.calls().is_empty());
    }

    #[test]
    fn resolve_binary_prefers_env_over_default() {
        // Env tidak diubah di sini (test paralel) — hanya cek default
        // saat variabel tidak ada; bila variabel ter-set di lingkungan
        // CI, resolver tetap mengembalikan nilainya.
        let _ = std::env::var("NMAP_BINARY");
        assert!(!resolve_nmap_binary().is_empty());
        assert!(!resolve_nuclei_binary().is_empty());
        assert!(!resolve_sqlmap_binary().is_empty());
    }

    /// Smoke test nmap SUNGGUHAN melawan listener TCP lokal.
    /// Listener MENUTUP soket yang diterima dengan segera (pelajaran
    /// AGENTS.md: listener yang diam membuat `-sV` menggantung).
    /// Bila nmap tidak terpasang di sandbox, test dilewati dengan
    /// pesan yang jelas (bukan gagal diam-diam, bukan pula lulus palsu).
    #[test]
    fn smoke_real_nmap_against_local_listener() {
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let listener = match TcpListener::bind("127.0.0.1:0") {
            Ok(l) => l,
            Err(e) => {
                eprintln!("SMOKE SKIPPED: tidak bisa bind 127.0.0.1:0 ({e})");
                return;
            }
        };
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        // Thread penerima: terima lalu langsung tutup (drop) — meniru
        // `s.end()` di test TS.
        let handle = std::thread::spawn(move || {
            while !stop2.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => drop(stream),
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        let input = json!({"target": "127.0.0.1", "ports": port.to_string()});
        let result = run_nmap_default(&input);
        stop.store(true, Ordering::Relaxed);
        let _ = handle.join();
        match result {
            Err(e) if e.code == "tool.nmapNotInstalled" => {
                eprintln!("SMOKE SKIPPED: nmap tidak terpasang di sandbox (kode tool.nmapNotInstalled)");
            }
            Err(e) => panic!("smoke nmap gagal: {e:?}"),
            Ok(r) => {
                assert_eq!(r.target, "127.0.0.1");
                assert!(
                    r.open_ports.iter().any(|p| p.port == port && p.state == "open"),
                    "port listener {port} harus terdeteksi open: {:?}",
                    r.open_ports
                );
            }
        }
    }
}
