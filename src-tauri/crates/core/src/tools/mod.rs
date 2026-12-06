//! Tool ofensif — port `src/tools/` + `electron/mcp/` (exec + runner).
//!
//! Port setia dari TypeScript. Semua error membawa KODE string yang sama
//! persis dengan katalog `src/i18n/errors.ts` (`nmap.*`, `nuclei.*`,
//! `sqlmap.*`, `tool.*`, `executor.*`); TERJEMAHAN pesan ke bahasa aktif
//! BUKAN bagian core — dilakukan lapisan command/MCP (T6) via katalog
//! yang sama. Satu-satunya kode baru adalah `tool.outputTooLarge`
//! (TS tidak punya kodenya: di sana maxBuffer menghasilkan Error biasa
//! yang pesannya diteruskan apa adanya).
//!
//! Keamanan: tool TIDAK PERNAH dirangkai dari string perintah bebas.
//! Argumen selalu array argv yang dirakit dari allowlist, proses
//! di-spawn TANPA shell, stdin selalu `null` (= /dev/null).

use std::fmt;
use std::time::Duration;

pub mod exec;
pub mod nmap;
pub mod nuclei;
pub mod runners;
pub mod sqlmap;

/// Batas output gabungan stdout+stderr per eksekusi — sama dengan TS
/// (`maxBuffer: 8 MB` di semua runner).
pub const MAX_BUFFER_BYTES: usize = 8 * 1024 * 1024;

/// Timeout eksekusi per tool — sama dengan TS.
pub const NMAP_TIMEOUT: Duration = Duration::from_secs(120);
pub const NUCLEI_TIMEOUT: Duration = Duration::from_secs(180);
pub const SQLMAP_TIMEOUT: Duration = Duration::from_secs(300);
pub const TEMPLATES_UPDATE_TIMEOUT: Duration = Duration::from_secs(600);

/// Output mentah dipotong ke 8000 karakter — sama dengan TS.
pub const RAW_OUTPUT_LIMIT: usize = 8000;

/// Kode untuk output yang melebihi [`MAX_BUFFER_BYTES`] — tidak ada di
/// katalog TS (di sana berupa Error biasa dengan pesan di bawah).
pub const OUTPUT_TOO_LARGE_CODE: &str = "tool.outputTooLarge";
pub const OUTPUT_TOO_LARGE_MESSAGE: &str = "Output tool melebihi batas maksimum.";

/// Error berkode — port `CodedError` di `src/i18n/errors.ts` (hanya
/// kode + params; pesan diterjemahkan di lapisan atas dari katalog).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError {
    pub code: String,
    pub params: Vec<(String, String)>,
}

impl ToolError {
    pub fn new(code: &str) -> Self {
        ToolError { code: code.to_string(), params: Vec::new() }
    }

    pub fn with(code: &str, key: &str, value: impl Into<String>) -> Self {
        ToolError { code: code.to_string(), params: vec![(key.to_string(), value.into())] }
    }

    /// Kode + detail (param `detail` — dipakai `tool.*Failed`).
    pub fn with_detail(code: &str, detail: &str) -> Self {
        Self::with(code, "detail", detail)
    }

    /// Error maxBuffer — kode `tool.outputTooLarge`, tanpa params.
    pub fn output_too_large() -> Self {
        ToolError::new(OUTPUT_TOO_LARGE_CODE)
    }

    /// Tambah satu param ke error yang sudah dibuat (builder).
    pub fn with_param(mut self, key: &str, value: impl Into<String>) -> Self {
        self.params.push((key.to_string(), value.into()));
        self
    }

    pub fn param(&self, key: &str) -> Option<&str> {
        self.params.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

impl fmt::Display for ToolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.code == OUTPUT_TOO_LARGE_CODE {
            return f.write_str(OUTPUT_TOO_LARGE_MESSAGE);
        }
        if let Some(detail) = self.param("detail") {
            return write!(f, "{}: {}", self.code, detail);
        }
        f.write_str(&self.code)
    }
}

impl std::error::Error for ToolError {}

/// Potong string ke `max` karakter (TS: `slice(0, max)`).
pub fn trunc(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}
