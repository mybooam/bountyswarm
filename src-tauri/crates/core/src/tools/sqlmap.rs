//! SQLMap — port `src/tools/sqlmap.ts` (validasi + argumen + parsing, murni).
//!
//! Hanya parameter GET (URL dengan query string). Level/risk dikunci ke 1
//! (paling ringan), `--batch` (tanpa prompt interaktif), satu thread,
//! timeout per-request 10 detik. Tidak ada `--os-shell`, `--sql-shell`,
//! `--dump`, atau flag destruktif lainnya.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use url::Url;

use super::ToolError;
use crate::agents::{SqlmapFinding, SqlmapResult};
use crate::validate::is_allowed_target;

pub const MAX_SQLMAP_FINDINGS: usize = 20;

/// Argumen SQLMap — port `SqlmapArgs` di TS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlmapArgs {
    pub target_url: String,
}

static GET_PARAM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[?&][^=&]+=[^&]*").unwrap());

pub fn validate_sqlmap_args(input: &serde_json::Value) -> Result<SqlmapArgs, ToolError> {
    let target_url = match input.get("targetUrl").and_then(|v| v.as_str()) {
        Some(s) => s,
        None => return Err(ToolError::new("sqlmap.targetNotString")),
    };
    let url = match Url::parse(target_url.trim()) {
        Ok(u) => u,
        Err(_) => return Err(ToolError::new("sqlmap.invalidUrl")),
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(ToolError::new("sqlmap.httpOnly"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ToolError::new("sqlmap.urlHasCredentials"));
    }
    let host = url.host_str().unwrap_or("");
    if !is_allowed_target(host) {
        return Err(ToolError::with("sqlmap.hostNotAllowed", "host", host));
    }
    // Sama dengan TS: uji regex terhadap `url.search` (termasuk '?').
    let search = format!("?{}", url.query().unwrap_or(""));
    if !GET_PARAM_RE.is_match(&search) {
        return Err(ToolError::new("sqlmap.needsParam"));
    }
    Ok(SqlmapArgs { target_url: url.to_string() })
}

pub fn default_sqlmap_args(target_url: &str) -> Result<SqlmapArgs, ToolError> {
    let mut obj = serde_json::Map::new();
    obj.insert("targetUrl".to_string(), serde_json::Value::String(target_url.to_string()));
    validate_sqlmap_args(&serde_json::Value::Object(obj))
}

/// Flag SQLMap dari allowlist. `output_dir` dibuat per-run oleh runner.
pub fn build_sqlmap_args(args: &SqlmapArgs, output_dir: &str) -> Vec<String> {
    vec![
        "-u".to_string(),
        args.target_url.clone(),
        "--batch".to_string(),
        "--level=1".to_string(),
        "--risk=1".to_string(),
        "--threads=1".to_string(),
        "--timeout=10".to_string(),
        "--retries=1".to_string(),
        "--flush-session".to_string(),
        "--output-dir".to_string(),
        output_dir.to_string(),
    ]
}

static PARAMETER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^Parameter:\s*(\S+)\s*\((GET|POST|Cookie|User-Agent|Referer)\)").unwrap()
});
static TYPE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*Type:\s*(.+?)\s*$").unwrap());
static TITLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*Title:\s*(.+?)\s*$").unwrap());
static VULNERABLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)is vulnerable").unwrap());
static INJECTABLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)is .* injectable").unwrap());

/// Parse output stdout SQLMap: blok "Parameter: x (GET)" + "Type:" + "Title:".
pub fn parse_sqlmap_output(raw: &str) -> SqlmapResult {
    let mut findings: Vec<SqlmapFinding> = Vec::new();
    let mut current: Option<SqlmapFinding> = None;
    let flush = |current: &mut Option<SqlmapFinding>, findings: &mut Vec<SqlmapFinding>| {
        if let Some(f) = current.take() {
            if !f.finding_type.is_empty() && !f.title.is_empty() {
                findings.push(f);
            }
        }
    };
    for line in raw.split('\n') {
        if let Some(pm) = PARAMETER_RE.captures(line) {
            flush(&mut current, &mut findings);
            current = Some(SqlmapFinding {
                parameter: format!("{} ({})", &pm[1], &pm[2]),
                finding_type: String::new(),
                title: String::new(),
            });
            continue;
        }
        if current.is_none() {
            continue;
        }
        if let Some(tm) = TYPE_RE.captures(line) {
            if let Some(f) = current.as_mut() {
                f.finding_type = tm[1].trim().to_string();
            }
        }
        if let Some(ti) = TITLE_RE.captures(line) {
            if let Some(f) = current.as_mut() {
                f.title = ti[1].trim().to_string();
            }
        }
        if findings.len() >= MAX_SQLMAP_FINDINGS {
            break;
        }
    }
    flush(&mut current, &mut findings);
    let vulnerable = !findings.is_empty()
        || VULNERABLE_RE.is_match(raw)
        || INJECTABLE_RE.is_match(raw);
    SqlmapResult { vulnerable, findings: findings.into_iter().take(MAX_SQLMAP_FINDINGS).collect() }
}

static NOT_INJECTABLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)do not appear to be injectable|all tested parameters").unwrap()
});

pub fn sqlmap_not_injectable(raw: &str) -> bool {
    NOT_INJECTABLE_RE.is_match(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validate_ok_and_normalizes_url() {
        let a = validate_sqlmap_args(&json!({"targetUrl": "http://localhost/search?q=test"})).unwrap();
        assert_eq!(a.target_url, "http://localhost/search?q=test");
    }

    #[test]
    fn validate_rejects_missing_and_bad_urls() {
        assert_eq!(validate_sqlmap_args(&json!({})).unwrap_err().code, "sqlmap.targetNotString");
        assert_eq!(
            validate_sqlmap_args(&json!({"targetUrl": "bukan url"})).unwrap_err().code,
            "sqlmap.invalidUrl"
        );
        assert_eq!(
            validate_sqlmap_args(&json!({"targetUrl": "ftp://localhost/?q=1"})).unwrap_err().code,
            "sqlmap.httpOnly"
        );
        assert_eq!(
            validate_sqlmap_args(&json!({"targetUrl": "http://u:p@localhost/?q=1"})).unwrap_err().code,
            "sqlmap.urlHasCredentials"
        );
        let e = validate_sqlmap_args(&json!({"targetUrl": "http://8.8.8.8/?q=1"})).unwrap_err();
        assert_eq!(e.code, "sqlmap.hostNotAllowed");
    }

    #[test]
    fn validate_requires_get_param() {
        for url in [
            "http://localhost/search",
            "http://localhost/search?",
            "http://localhost/search?=x",
            "http://localhost/search?flag",
        ] {
            let e = validate_sqlmap_args(&json!({"targetUrl": url})).unwrap_err();
            assert_eq!(e.code, "sqlmap.needsParam", "url={url}");
        }
        assert!(validate_sqlmap_args(&json!({"targetUrl": "http://localhost/s?q="})).is_ok());
        assert!(validate_sqlmap_args(&json!({"targetUrl": "http://localhost/s?a=1&b=2"})).is_ok());
    }

    #[test]
    fn build_args_exact_flags_no_destructive_flag() {
        let args = SqlmapArgs { target_url: "http://localhost/s?q=1".into() };
        let out = build_sqlmap_args(&args, "/tmp/out-1");
        assert_eq!(
            out,
            vec![
                "-u", "http://localhost/s?q=1", "--batch", "--level=1", "--risk=1",
                "--threads=1", "--timeout=10", "--retries=1", "--flush-session",
                "--output-dir", "/tmp/out-1"
            ]
        );
        let joined = out.join(" ");
        assert!(!joined.contains("--dump"));
        assert!(!joined.contains("--os-shell"));
        assert!(!joined.contains("--sql-shell"));
    }

    const SAMPLE: &str = r#"[12:00:00] [INFO] testing connection
Parameter: q (GET)
    Type: boolean-based blind
    Title: AND boolean-based blind - WHERE or HAVING clause
Parameter: id (GET)
    Type: error-based
    Title: MySQL >= 5.0 AND error-based - WHERE, HAVING, ORDER BY or GROUP BY clause
Parameter: kosong (GET)
"#;

    #[test]
    fn parse_finds_parameter_blocks() {
        let r = parse_sqlmap_output(SAMPLE);
        assert!(r.vulnerable);
        assert_eq!(r.findings.len(), 2);
        assert_eq!(r.findings[0].parameter, "q (GET)");
        assert_eq!(r.findings[0].finding_type, "boolean-based blind");
        assert!(r.findings[0].title.contains("AND boolean-based blind"));
        assert_eq!(r.findings[1].parameter, "id (GET)");
        // Blok tanpa Type/Title tidak jadi temuan.
        assert!(!r.findings.iter().any(|f| f.parameter.starts_with("kosong")));
    }

    #[test]
    fn parse_vulnerable_by_text_even_without_blocks() {
        let r = parse_sqlmap_output("GET parameter 'q' is vulnerable. Do you want to keep testing?");
        assert!(r.vulnerable);
        assert!(r.findings.is_empty());
        let r2 = parse_sqlmap_output("GET parameter 'q' is boolean-based blind injectable");
        assert!(r2.vulnerable);
        let r3 = parse_sqlmap_output("all tested parameters do not appear to be injectable");
        assert!(!r3.vulnerable);
    }

    #[test]
    fn not_injectable_detection() {
        assert!(sqlmap_not_injectable("GET parameter 'q' do not appear to be injectable"));
        assert!(sqlmap_not_injectable("all tested parameters do not appear to be injectable"));
        assert!(!sqlmap_not_injectable("parameter 'q' is vulnerable"));
    }

    #[test]
    fn parse_caps_at_20_findings() {
        let mut raw = String::new();
        for i in 0..30 {
            raw.push_str(&format!("Parameter: p{i} (GET)\n    Type: boolean-based blind\n    Title: T{i}\n"));
        }
        let r = parse_sqlmap_output(&raw);
        assert_eq!(r.findings.len(), 20);
        assert!(r.vulnerable);
    }
}
