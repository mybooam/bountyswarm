//! Nuclei — port `src/tools/nuclei.ts` (validasi + argumen + parsing, murni).
//!
//! Keamanan: target harus URL http(s) dengan host yang lolos
//! `is_allowed_target`; template hanya dari allowlist karakter + dilarang
//! `..` (tidak ada path traversal); severity hanya dari enum. Nuclei
//! dijalankan dengan `-jsonl -silent -no-color -duc` — tanpa update
//! otomatis, tanpa template download saat scan.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use url::Url;

use super::{ToolError, trunc};
use crate::agents::NucleiFinding;
use crate::validate::is_allowed_target;

pub const DEFAULT_NUCLEI_TEMPLATES: &str = "http/technologies";
pub const MAX_NUCLEI_FINDINGS: usize = 100;

pub const SEVERITIES: [&str; 6] = ["critical", "high", "medium", "low", "info", "unknown"];

/// Argumen Nuclei — port `NucleiArgs` di TS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NucleiArgs {
    pub target_url: String,
    pub templates: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
}

static TEMPLATE_CHARS_RE: LazyLock<Regex> = LazyLock::new(|| {
    // Allowlist: ID template + path absolut Unix + path absolut Windows
    // (drive colon, backslash, spasi, parens). Runner memakai exec TANPA
    // shell, jadi nilai -t adalah satu argv utuh — ; & | $ ` " ' < > * ? #
    // tetap ditolak; traversal '..' dicegah di atas.
    Regex::new(r"^[A-Za-z0-9/_,.\-:\\() ]+$").unwrap()
});

pub fn validate_nuclei_args(input: &serde_json::Value) -> Result<NucleiArgs, ToolError> {
    let target_url = match input.get("targetUrl").and_then(|v| v.as_str()) {
        Some(s) => s,
        None => return Err(ToolError::new("nuclei.targetNotString")),
    };
    let url = match Url::parse(target_url.trim()) {
        Ok(u) => u,
        Err(_) => return Err(ToolError::new("nuclei.invalidUrl")),
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(ToolError::new("nuclei.httpOnly"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ToolError::new("nuclei.urlHasCredentials"));
    }
    let host = url.host_str().unwrap_or("");
    if !is_allowed_target(host) {
        return Err(ToolError::with("nuclei.hostNotAllowed", "host", host));
    }
    let tpl = match input.get("templates").and_then(|v| v.as_str()) {
        Some(s) if !s.trim().is_empty() => s.trim().to_string(),
        _ => DEFAULT_NUCLEI_TEMPLATES.to_string(),
    };
    if tpl.chars().count() > 500 {
        return Err(ToolError::new("nuclei.templatesTooLong"));
    }
    if tpl.contains("..") {
        return Err(ToolError::new("nuclei.noDotDot"));
    }
    if !TEMPLATE_CHARS_RE.is_match(&tpl) {
        return Err(ToolError::new("nuclei.invalidTemplateChars"));
    }
    let mut sev: Option<String> = None;
    if let Some(s) = input.get("severity").and_then(|v| v.as_str()) {
        if !s.trim().is_empty() {
            let mut parts = Vec::new();
            for p in s.split(',') {
                let p = p.trim().to_lowercase();
                if !SEVERITIES.contains(&p.as_str()) {
                    return Err(ToolError::with("nuclei.unknownSeverity", "severity", p.as_str()));
                }
                parts.push(p);
            }
            sev = Some(parts.join(","));
        }
    }
    Ok(NucleiArgs { target_url: url.to_string(), templates: tpl, severity: sev })
}

pub fn default_nuclei_args(target_url: &str, templates: Option<&str>) -> Result<NucleiArgs, ToolError> {
    let mut obj = serde_json::Map::new();
    obj.insert("targetUrl".to_string(), serde_json::Value::String(target_url.to_string()));
    if let Some(t) = templates {
        obj.insert("templates".to_string(), serde_json::Value::String(t.to_string()));
    }
    validate_nuclei_args(&serde_json::Value::Object(obj))
}

/// Flag Nuclei dari allowlist — tidak ada input bebas dari LLM/renderer.
pub fn build_nuclei_args(args: &NucleiArgs) -> Vec<String> {
    let mut out = vec![
        "-u".to_string(),
        args.target_url.clone(),
        "-t".to_string(),
        args.templates.clone(),
        "-jsonl".to_string(),
        "-silent".to_string(),
        "-no-color".to_string(),
        "-duc".to_string(),
    ];
    if let Some(sev) = &args.severity {
        out.push("-severity".to_string());
        out.push(sev.clone());
    }
    out
}

/// Parse output JSONL Nuclei (satu objek JSON per baris).
pub fn parse_nuclei_jsonl(raw: &str) -> Vec<NucleiFinding> {
    let mut findings = Vec::new();
    for line in raw.split('\n') {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<serde_json::Value>(trimmed) else { continue };
        let Some(obj) = obj.as_object() else { continue };
        let info = obj.get("info").and_then(|v| v.as_object());
        let template_id = obj
            .get("template-id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let name = info
            .and_then(|i| i.get("name"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| template_id.clone());
        let severity_raw = info
            .and_then(|i| i.get("severity"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_else(|| "info".to_string());
        let severity = if SEVERITIES.contains(&severity_raw.as_str()) { severity_raw } else { "info".to_string() };
        let matched_at = obj
            .get("matched-at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let host = obj.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if template_id.is_empty() || matched_at.is_empty() {
            continue;
        }
        findings.push(NucleiFinding {
            template_id,
            name,
            severity,
            matched_at,
            host,
            description: info
                .and_then(|i| i.get("description"))
                .and_then(|v| v.as_str())
                .map(|s| trunc(s, 500)),
        });
        if findings.len() >= MAX_NUCLEI_FINDINGS {
            break;
        }
    }
    findings
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validate_defaults_templates_and_normalizes_url() {
        let a = validate_nuclei_args(&json!({"targetUrl": "http://localhost:8080"})).unwrap();
        assert_eq!(a.target_url, "http://localhost:8080/");
        assert_eq!(a.templates, "http/technologies");
        assert_eq!(a.severity, None);
    }

    #[test]
    fn validate_rejects_target_not_string() {
        assert_eq!(
            validate_nuclei_args(&json!({})).unwrap_err().code,
            "nuclei.targetNotString"
        );
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": 42})).unwrap_err().code,
            "nuclei.targetNotString"
        );
    }

    #[test]
    fn validate_rejects_invalid_and_non_http_urls() {
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": "bukan url"})).unwrap_err().code,
            "nuclei.invalidUrl"
        );
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": "ftp://localhost/x"})).unwrap_err().code,
            "nuclei.httpOnly"
        );
    }

    #[test]
    fn validate_rejects_credentials_and_disallowed_host() {
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": "http://user:pass@localhost/"})).unwrap_err().code,
            "nuclei.urlHasCredentials"
        );
        let e = validate_nuclei_args(&json!({"targetUrl": "http://8.8.8.8/"})).unwrap_err();
        assert_eq!(e.code, "nuclei.hostNotAllowed");
        assert_eq!(e.param("host"), Some("8.8.8.8"));
    }

    #[test]
    fn validate_rejects_templates_too_long_dotdot_and_bad_chars() {
        let long = "a".repeat(501);
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "templates": long})).unwrap_err().code,
            "nuclei.templatesTooLong"
        );
        assert_eq!(
            validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "templates": "http/../x"})).unwrap_err().code,
            "nuclei.noDotDot"
        );
        for bad in ["a;b", "a|b", "a$b", "a`b", "a\"b", "a'b", "a<b", "a>b", "a*b", "a?b", "a#b", "$(whoami)"] {
            let e = validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "templates": bad})).unwrap_err();
            assert_eq!(e.code, "nuclei.invalidTemplateChars", "templates={bad}");
        }
    }

    #[test]
    fn validate_accepts_windows_absolute_paths() {
        for tpl in [
            r"C:\Users\ASUS\AppData\Local\Temp\bountyswarm-verify-template.yaml",
            r"D:\Dev\Bug Bounty\templates\custom.yaml",
            r"C:\Program Files (x86)\nuclei\templates",
            "/tmp/bountyswarm-verify-template.yaml",
            "http/technologies,http/exposures",
        ] {
            let a = validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "templates": tpl}));
            assert!(a.is_ok(), "templates={tpl}: {:?}", a.err());
        }
    }

    #[test]
    fn validate_normalizes_severity_and_rejects_unknown() {
        let a = validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "severity": "High, CRITICAL "})).unwrap();
        assert_eq!(a.severity.as_deref(), Some("high,critical"));
        let e = validate_nuclei_args(&json!({"targetUrl": "http://localhost/", "severity": "fatal"})).unwrap_err();
        assert_eq!(e.code, "nuclei.unknownSeverity");
        assert_eq!(e.param("severity"), Some("fatal"));
    }

    #[test]
    fn build_args_with_and_without_severity() {
        let a = NucleiArgs { target_url: "http://localhost/".into(), templates: "http/technologies".into(), severity: None };
        assert_eq!(
            build_nuclei_args(&a),
            vec!["-u", "http://localhost/", "-t", "http/technologies", "-jsonl", "-silent", "-no-color", "-duc"]
        );
        let b = NucleiArgs { severity: Some("high,critical".into()), ..a };
        assert_eq!(build_nuclei_args(&b).len(), 10);
        assert_eq!(&build_nuclei_args(&b)[8..], ["-severity", "high,critical"]);
    }

    #[test]
    fn parse_jsonl_skips_junk_and_enforces_required_fields() {
        let raw = r#"[INF] nuclei memulai scan
{"template-id":"http-technologies","info":{"name":"Tech Detect","severity":"info","description":"d"},"matched-at":"http://localhost/","host":"localhost"}
bukan json {x
{"template-id":"","info":{"name":"Tanpa ID"},"matched-at":"http://localhost/"}
{"template-id":"no-matched","info":{"name":"Tanpa matched-at"},"host":"localhost"}
{"template-id":"cve-2021","info":{"name":"CVE","severity":"CRITICAL"},"matched-at":"http://localhost/x","host":"localhost"}
{"template-id":"weird-sev","info":{"name":"W","severity":"fatal"},"matched-at":"http://localhost/y","host":"localhost"}
"#;
        let f = parse_nuclei_jsonl(raw);
        assert_eq!(f.len(), 3);
        assert_eq!(f[0].template_id, "http-technologies");
        assert_eq!(f[0].name, "Tech Detect");
        assert_eq!(f[0].severity, "info");
        assert_eq!(f[1].severity, "critical"); // lowercase dinormalisasi
        assert_eq!(f[2].severity, "info"); // severity tak dikenal → info
    }

    #[test]
    fn parse_jsonl_caps_at_100_findings() {
        let line = r#"{"template-id":"t","info":{"name":"T","severity":"info"},"matched-at":"http://localhost/","host":"localhost"}"#;
        let raw = std::iter::repeat_n(line, 150).collect::<Vec<_>>().join("\n");
        assert_eq!(parse_nuclei_jsonl(&raw).len(), 100);
    }

    #[test]
    fn default_args_validates_and_applies_template() {
        let a = default_nuclei_args("http://localhost:8080", Some("http/cves")).unwrap();
        assert_eq!(a.templates, "http/cves");
        assert!(default_nuclei_args("localhost", None).is_err());
    }
}
