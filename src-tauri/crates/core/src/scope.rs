//! Scope program — port setia `src/scope/scope.ts`.
//!
//! Prinsip: BountySwarm hanya menyerang target yang Bos punya izinnya.
//! - Localhost + IP privat SELALU diizinkan (pengujian lokal, tidak butuh
//!   program).
//! - Domain publik HANYA diizinkan bila tercantum di salah satu program
//!   scope, dan tool-nya diizinkan program itu.
//! - Modul ini hanya menjawab "program mana yang mengizinkan host+tool
//!   ini" — enforcement ada di pipeline (bukan di sini).
//!
//! T6 TIDAK mem-port file scope.json (load/save) — pipeline menerima
//! daftar programs sebagai parameter; store file jadi fase lain.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

use crate::tools::ToolError;
use crate::validate::is_allowed_target;

/// Tool yang boleh dibatasi scope — sama dengan `SCOPE_TOOLS` di TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScopeTool {
    Nmap,
    Nuclei,
    Sqlmap,
}

impl ScopeTool {
    pub fn as_str(&self) -> &'static str {
        match self {
            ScopeTool::Nmap => "nmap",
            ScopeTool::Nuclei => "nuclei",
            ScopeTool::Sqlmap => "sqlmap",
        }
    }

    pub fn from_str(s: &str) -> Option<ScopeTool> {
        match s {
            "nmap" => Some(ScopeTool::Nmap),
            "nuclei" => Some(ScopeTool::Nuclei),
            "sqlmap" => Some(ScopeTool::Sqlmap),
            _ => None,
        }
    }
}

/// Satu program bug bounty — port `ProgramScope` di TS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgramScope {
    /// Handle program, mis. "contoh-program" (dipakai juga untuk
    /// HackerOne team_handle).
    pub handle: String,
    /// Domain yang diizinkan: "example.com" atau "*.example.com".
    pub domains: Vec<String>,
    /// Tool yang boleh dipakai untuk program ini.
    pub tools: Vec<ScopeTool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// File scope utuh — port `ScopeFile` di TS.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScopeFile {
    pub programs: Vec<ProgramScope>,
}

pub const MAX_PROGRAMS: usize = 50;

static HANDLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9\-_]{1,63}$").unwrap());
static DOMAIN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\*\.)?[a-z0-9][a-z0-9\-]*(\.[a-z0-9][a-z0-9\-]*)+$").unwrap()
});

/// Localhost + IP privat: selalu dalam scope (pengujian lokal).
pub fn is_local_host(host: &str) -> bool {
    let h = host.trim().to_lowercase();
    h == "localhost"
        || h.starts_with("127.")
        || h.starts_with("192.168.")
        || h.starts_with("10.")
        || is_172_private(&h)
        || h == "::1"
        || h == "[::1]"
}

/// 172.16.0.0/12 — oktet kedua 16–31.
fn is_172_private(host: &str) -> bool {
    if !host.starts_with("172.") {
        return false;
    }
    let second: Option<i64> = host.split('.').nth(1).and_then(|s| s.parse().ok());
    matches!(second, Some(n) if (16..=31).contains(&n))
}

/// Apakah `host` cocok dengan satu entri domain (mendukung "*.example.com").
/// Wildcard hanya cocok untuk subdomain (termasuk dalam), BUKAN apex.
pub fn domain_matches(pattern: &str, host: &str) -> bool {
    let p = pattern.trim().to_lowercase();
    let h = host.trim().to_lowercase();
    if p.is_empty() || h.is_empty() {
        return false;
    }
    if let Some(suffix) = p.strip_prefix('*') {
        // suffix = ".example.com"
        return h.ends_with(suffix) && h.len() > suffix.len();
    }
    h == p
}

/// Program pertama (urut file) yang mengizinkan host+tool ini, atau None.
/// Lokal tidak butuh program — kembalikan None untuk host lokal (sama
/// seperti TS: pemanggil membedakan via `check_scope`).
pub fn match_scope<'a>(
    programs: &'a [ProgramScope],
    host: &str,
    tool: ScopeTool,
) -> Option<&'a ProgramScope> {
    let h = host.trim().to_lowercase();
    if h.is_empty() {
        return None;
    }
    if is_local_host(&h) {
        return None;
    }
    for program in programs {
        if !program.tools.contains(&tool) {
            continue;
        }
        if program.domains.iter().any(|d| domain_matches(d, &h)) {
            return Some(program);
        }
    }
    None
}

/// Hasil pemeriksaan scope untuk satu (host, tool) — port `ScopeCheck` di TS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopeCheck {
    /// Localhost/IP privat — selalu diizinkan.
    Local,
    /// Diizinkan oleh program (handle-nya dibawa).
    Program(ProgramScope),
    /// Di luar scope — tool TIDAK boleh jalan.
    Denied,
}

impl ScopeCheck {
    pub fn allowed(&self) -> bool {
        !matches!(self, ScopeCheck::Denied)
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            ScopeCheck::Local => "local",
            ScopeCheck::Program(_) => "program",
            ScopeCheck::Denied => "denied",
        }
    }

    pub fn program_handle(&self) -> Option<&str> {
        match self {
            ScopeCheck::Program(p) => Some(&p.handle),
            _ => None,
        }
    }
}

pub fn check_scope(programs: &[ProgramScope], host: &str, tool: ScopeTool) -> ScopeCheck {
    let h = host.trim().to_lowercase();
    if is_local_host(&h) {
        return ScopeCheck::Local;
    }
    match match_scope(programs, &h, tool) {
        Some(program) => ScopeCheck::Program(program.clone()),
        None => ScopeCheck::Denied,
    }
}

/// Validasi file scope utuh (dari renderer / dari disk) — port
/// `validateScopeFile` di TS, kode error sama persis.
pub fn validate_scope_file(input: &serde_json::Value) -> Result<ScopeFile, ToolError> {
    let obj = match input.as_object() {
        Some(o) => o,
        None => return Err(ToolError::new("scope.invalidFile")),
    };
    let raw = match obj.get("programs").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return Err(ToolError::new("scope.programsNotArray")),
    };
    if raw.len() > MAX_PROGRAMS {
        return Err(ToolError::with(
            "scope.tooManyPrograms",
            "max",
            MAX_PROGRAMS.to_string(),
        ));
    }
    let mut seen: Vec<String> = Vec::new();
    let mut programs: Vec<ProgramScope> = Vec::new();
    for (i, item) in raw.iter().enumerate() {
        let p = item.as_object().cloned().unwrap_or_default();
        let handle = p
            .get("handle")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !HANDLE_RE.is_match(&handle) {
            return Err(ToolError::with(
                "scope.invalidHandle",
                "index",
                (i + 1).to_string(),
            ));
        }
        if seen.contains(&handle) {
            return Err(ToolError::with("scope.duplicateHandle", "handle", &handle));
        }
        seen.push(handle.clone());
        let domains_raw = match p.get("domains").and_then(|v| v.as_array()) {
            Some(d) if !d.is_empty() && d.len() <= 100 => d,
            _ => return Err(ToolError::with("scope.invalidDomains", "handle", &handle)),
        };
        let mut domains: Vec<String> = Vec::new();
        for d in domains_raw {
            let ds = match d.as_str() {
                Some(s) => s.trim().to_lowercase(),
                None => {
                    return Err(ToolError::with(
                        "scope.invalidDomain",
                        "handle",
                        handle.clone(),
                    ))
                }
            };
            if !DOMAIN_RE.is_match(&ds) {
                return Err(ToolError::with("scope.invalidDomain", "handle", handle.clone())
                    .with_param("domain", ds));
            }
            domains.push(ds);
        }
        let tools_raw = match p.get("tools").and_then(|v| v.as_array()) {
            Some(t) if !t.is_empty() => t,
            _ => return Err(ToolError::with("scope.emptyTools", "handle", &handle)),
        };
        let mut tools: Vec<ScopeTool> = Vec::new();
        for t in tools_raw {
            let ts = t.as_str().unwrap_or("");
            match ScopeTool::from_str(ts) {
                Some(tool) => tools.push(tool),
                None => {
                    return Err(ToolError::with("scope.unknownTool", "handle", handle.clone())
                        .with_param("tool", ts.to_string()))
                }
            }
        }
        let notes = p
            .get("notes")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().chars().take(500).collect::<String>())
            .filter(|s| !s.is_empty());
        // Dedupe (mempertahankan urutan pertama) — sama seperti TS (Set).
        let mut domains_dedup: Vec<String> = Vec::new();
        for d in domains {
            if !domains_dedup.contains(&d) {
                domains_dedup.push(d);
            }
        }
        let mut tools_dedup: Vec<ScopeTool> = Vec::new();
        for t in tools {
            if !tools_dedup.contains(&t) {
                tools_dedup.push(t);
            }
        }
        programs.push(ProgramScope {
            handle,
            domains: domains_dedup,
            tools: tools_dedup,
            notes,
        });
    }
    Ok(ScopeFile { programs })
}

/// Ambil host dari target langkah (host mentah nmap, atau URL nuclei/sqlmap).
pub fn host_of_target(target: &str) -> String {
    let t = target.trim();
    if let Ok(u) = url::Url::parse(t) {
        if u.scheme() == "http" || u.scheme() == "https" {
            if let Some(host) = u.host_str() {
                return host.to_string();
            }
        }
    }
    t.to_lowercase()
}

/// Apakah target lolos `isAllowedTarget` DAN scope (dipakai pipeline
/// sebelum tool jalan).
pub fn is_target_in_scope(
    programs: &[ProgramScope],
    target: &str,
    tool: ScopeTool,
) -> ScopeCheck {
    let host = host_of_target(target);
    if !is_allowed_target(&host) {
        return ScopeCheck::Denied;
    }
    check_scope(programs, &host, tool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn prog(handle: &str, domains: &[&str], tools: &[ScopeTool]) -> ProgramScope {
        ProgramScope {
            handle: handle.to_string(),
            domains: domains.iter().map(|s| s.to_string()).collect(),
            tools: tools.to_vec(),
            notes: None,
        }
    }

    #[test]
    fn local_hosts_always_in_scope() {
        for h in [
            "localhost",
            "LOCALHOST",
            "127.0.0.1",
            "127.9.9.9",
            "192.168.1.1",
            "10.0.0.5",
            "172.16.0.1",
            "172.31.255.255",
            "::1",
            "[::1]",
        ] {
            assert!(is_local_host(h), "{h} harus lokal");
            assert!(check_scope(&[], h, ScopeTool::Nmap).allowed());
        }
        // 172.15 dan 172.32 BUKAN privat /12.
        assert!(!is_local_host("172.15.0.1"));
        assert!(!is_local_host("172.32.0.1"));
        assert!(!is_local_host("8.8.8.8"));
    }

    #[test]
    fn wildcard_matches_subdomains_not_apex() {
        assert!(domain_matches("*.example.com", "sub.example.com"));
        assert!(domain_matches("*.example.com", "a.b.example.com"));
        assert!(!domain_matches("*.example.com", "example.com"));
        assert!(!domain_matches("*.example.com", "notexample.com"));
        assert!(!domain_matches("*.example.com", "example.com.evil.com"));
        assert!(domain_matches("example.com", "example.com"));
        assert!(domain_matches("EXAMPLE.COM", "example.com"));
        assert!(!domain_matches("example.com", "sub.example.com"));
        assert!(!domain_matches("", "example.com"));
    }

    #[test]
    fn match_scope_first_program_wins_and_tool_gated() {
        let programs = vec![
            prog("prog-a", &["*.example.com"], &[ScopeTool::Nmap]),
            prog("prog-b", &["*.example.com"], &[ScopeTool::Nuclei]),
        ];
        assert_eq!(
            match_scope(&programs, "x.example.com", ScopeTool::Nmap)
                .unwrap()
                .handle,
            "prog-a"
        );
        assert_eq!(
            match_scope(&programs, "x.example.com", ScopeTool::Nuclei)
                .unwrap()
                .handle,
            "prog-b"
        );
        assert!(match_scope(&programs, "x.example.com", ScopeTool::Sqlmap).is_none());
        assert!(match_scope(&programs, "other.com", ScopeTool::Nmap).is_none());
        // Lokal tidak butuh program.
        assert!(match_scope(&programs, "localhost", ScopeTool::Nmap).is_none());
    }

    #[test]
    fn check_scope_kinds() {
        let programs = vec![prog("acme", &["example.com"], &[ScopeTool::Nmap])];
        assert_eq!(
            check_scope(&programs, "localhost", ScopeTool::Nmap),
            ScopeCheck::Local
        );
        let c = check_scope(&programs, "example.com", ScopeTool::Nmap);
        assert!(c.allowed());
        assert_eq!(c.kind_str(), "program");
        assert_eq!(c.program_handle(), Some("acme"));
        assert_eq!(
            check_scope(&programs, "example.com", ScopeTool::Nuclei),
            ScopeCheck::Denied
        );
        assert_eq!(
            check_scope(&programs, "evil.com", ScopeTool::Nmap),
            ScopeCheck::Denied
        );
    }

    #[test]
    fn validate_scope_file_valid_and_normalized() {
        let file = validate_scope_file(&json!({
            "programs": [
                {"handle": "Acme-1", "domains": ["Example.COM", "example.com", "*.example.com"], "tools": ["nmap", "nmap"], "notes": "  catatan  "},
            ]
        }))
        .unwrap();
        assert_eq!(file.programs.len(), 1);
        assert_eq!(file.programs[0].handle, "acme-1");
        assert_eq!(
            file.programs[0].domains,
            vec!["example.com", "*.example.com"]
        );
        assert_eq!(file.programs[0].tools, vec![ScopeTool::Nmap]);
        assert_eq!(file.programs[0].notes.as_deref(), Some("catatan"));
    }

    #[test]
    fn validate_scope_file_rejects_bad_inputs() {
        // Bukan objek.
        assert_eq!(
            validate_scope_file(&json!([])).unwrap_err().code,
            "scope.invalidFile"
        );
        // programs bukan array.
        assert_eq!(
            validate_scope_file(&json!({"programs": {}}))
                .unwrap_err()
                .code,
            "scope.programsNotArray"
        );
        // Handle tidak valid (terlalu pendek / karakter liar).
        assert_eq!(
            validate_scope_file(&json!({"programs": [{"handle": "x", "domains": ["a.com"], "tools": ["nmap"]}]})).unwrap_err().code,
            "scope.invalidHandle"
        );
        // Duplikat handle (case-insensitive setelah lowercased).
        assert_eq!(
            validate_scope_file(&json!({"programs": [
                {"handle": "acme", "domains": ["a.com"], "tools": ["nmap"]},
                {"handle": "ACME", "domains": ["b.com"], "tools": ["nmap"]},
            ]}))
            .unwrap_err()
            .code,
            "scope.duplicateHandle"
        );
        // Domain tidak valid.
        assert_eq!(
            validate_scope_file(&json!({"programs": [{"handle": "acme", "domains": ["not a domain"], "tools": ["nmap"]}]})).unwrap_err().code,
            "scope.invalidDomain"
        );
        // Domains kosong.
        assert_eq!(
            validate_scope_file(&json!({"programs": [{"handle": "acme", "domains": [], "tools": ["nmap"]}]})).unwrap_err().code,
            "scope.invalidDomains"
        );
        // Tools kosong.
        assert_eq!(
            validate_scope_file(&json!({"programs": [{"handle": "acme", "domains": ["a.com"], "tools": []}]})).unwrap_err().code,
            "scope.emptyTools"
        );
        // Tool tidak dikenal.
        assert_eq!(
            validate_scope_file(&json!({"programs": [{"handle": "acme", "domains": ["a.com"], "tools": ["zap"]}]})).unwrap_err().code,
            "scope.unknownTool"
        );
        // Terlalu banyak program.
        let many: Vec<serde_json::Value> = (0..51)
            .map(|i| json!({"handle": format!("p{i:02}"), "domains": ["a.com"], "tools": ["nmap"]}))
            .collect();
        assert_eq!(
            validate_scope_file(&json!({"programs": many}))
                .unwrap_err()
                .code,
            "scope.tooManyPrograms"
        );
    }

    #[test]
    fn host_of_target_url_vs_raw() {
        assert_eq!(host_of_target("http://Example.COM:8080/cari?q=1"), "example.com");
        assert_eq!(host_of_target("https://sub.example.com/x"), "sub.example.com");
        assert_eq!(host_of_target("LOCALHOST"), "localhost");
        assert_eq!(host_of_target("  192.168.1.5  "), "192.168.1.5");
        // Bukan URL http(s) → mentah lowercased.
        assert_eq!(host_of_target("ftp://example.com/x"), "ftp://example.com/x");
    }

    #[test]
    fn is_target_in_scope_denies_disallowed_host() {
        let programs = vec![prog("acme", &["example.com"], &[ScopeTool::Nmap])];
        assert!(is_target_in_scope(&programs, "example.com", ScopeTool::Nmap).allowed());
        assert!(!is_target_in_scope(&programs, "http://evil.com", ScopeTool::Nmap).allowed());
        // Host tidak lolos isAllowedTarget (mis. spasi) → denied.
        assert!(!is_target_in_scope(&programs, "exa mple.com", ScopeTool::Nmap).allowed());
    }
}
