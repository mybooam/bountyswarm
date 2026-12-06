//! Nmap — port `src/tools/nmap.ts` (validasi + argumen + parsing, murni).
//!
//! Argumen yang diizinkan sengaja sempit: target harus lolos
//! `is_allowed_target`; ports daftar/range, total maksimal 2048;
//! serviceScan hanya `-sV`. Executor tidak boleh merangkai flag sendiri.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::ToolError;
use crate::agents::OpenPort;
use crate::agents::Protocol;
use crate::validate::is_allowed_target;

pub const DEFAULT_NMAP_PORTS: &str = "1-1024";
pub const MAX_PORT_COUNT: usize = 2048;

/// Argumen nmap — port `NmapArgs` di TS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NmapArgs {
    pub target: String,
    pub ports: String,
    pub service_scan: bool,
}

pub fn default_nmap_args(target: &str) -> NmapArgs {
    NmapArgs { target: target.to_string(), ports: DEFAULT_NMAP_PORTS.to_string(), service_scan: true }
}

static PORTS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\d+(-\d+)?(,\d+(-\d+)?)*$").unwrap());

/// Hitung total port — aritmetika SAMA PERSIS dengan TS (range terbalik
/// seperti `10-5` menghasilkan jumlah negatif, bukan error di sini).
pub fn count_ports(ports: &str) -> i64 {
    let mut total: i64 = 0;
    for part in ports.split(',') {
        let mut it = part.split('-');
        let a: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        match it.next() {
            None => total += 1,
            Some(b) => total += b.parse::<i64>().unwrap_or(0) - a + 1,
        }
    }
    total
}

pub fn validate_nmap_args(input: &serde_json::Value) -> Result<NmapArgs, ToolError> {
    if !input.is_object() {
        return Err(ToolError::new("nmap.argsNotObject"));
    }
    let target = input
        .get("target")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    if !is_allowed_target(&target) {
        return Err(ToolError::with(
            "nmap.targetNotAllowed",
            "target",
            if target.is_empty() { "(kosong)".to_string() } else { target },
        ));
    }
    let ports = input
        .get("ports")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| DEFAULT_NMAP_PORTS.to_string());
    if !PORTS_RE.is_match(&ports) {
        return Err(ToolError::with("nmap.invalidPorts", "ports", ports.as_str()));
    }
    for part in ports.split(',') {
        for n in part.split('-') {
            let num: i64 = match n.parse() {
                Ok(v) => v,
                Err(_) => return Err(ToolError::with("nmap.portOutOfRange", "ports", ports.as_str())),
            };
            if !(1..=65535).contains(&num) {
                return Err(ToolError::with("nmap.portOutOfRange", "ports", ports.as_str()));
            }
        }
    }
    if count_ports(&ports) > MAX_PORT_COUNT as i64 {
        return Err(ToolError::with("nmap.tooManyPorts", "max", MAX_PORT_COUNT.to_string()));
    }
    let service_scan = match input.get("serviceScan") {
        None => true,
        Some(v) => v.as_bool() == Some(true),
    };
    Ok(NmapArgs { target, ports, service_scan })
}

/// Flag nmap yang diizinkan — dirakit di sini, TIDAK dari string bebas.
pub fn build_nmap_args(a: &NmapArgs) -> Vec<String> {
    let mut args = vec![
        "-Pn".to_string(),
        "-sT".to_string(),
        "-T4".to_string(),
        "-p".to_string(),
        a.ports.clone(),
    ];
    if a.service_scan {
        args.push("-sV".to_string());
    }
    args.push(a.target.clone());
    args
}

static PORT_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(\d+)/(tcp|udp)\s+(\S+)\s+(\S+)").unwrap());

/// Parse output nmap menjadi daftar port. Baris selain "PORT ..." diabaikan.
pub fn parse_nmap_output(text: &str) -> Vec<OpenPort> {
    let mut out = Vec::new();
    for line in text.split('\n') {
        let trimmed = line.trim();
        let Some(m) = PORT_LINE_RE.captures(trimmed) else { continue };
        let Ok(port) = m[1].parse::<u16>() else { continue };
        out.push(OpenPort {
            port,
            protocol: if &m[2] == "tcp" { Protocol::Tcp } else { Protocol::Udp },
            state: m[3].to_string(),
            service: m[4].to_string(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validate_defaults_to_1_1024_and_service_scan() {
        let a = validate_nmap_args(&json!({"target": "localhost"})).unwrap();
        assert_eq!(a.target, "localhost");
        assert_eq!(a.ports, "1-1024");
        assert!(a.service_scan);
    }

    #[test]
    fn validate_trims_and_lowercases_target() {
        let a = validate_nmap_args(&json!({"target": "  LOCALHOST ", "ports": "80,443", "serviceScan": false})).unwrap();
        assert_eq!(a.target, "localhost");
        assert_eq!(a.ports, "80,443");
        assert!(!a.service_scan);
    }

    #[test]
    fn validate_rejects_non_object() {
        for bad in [json!(null), json!("x"), json!([1]), json!(42)] {
            assert_eq!(validate_nmap_args(&bad).unwrap_err().code, "nmap.argsNotObject");
        }
    }

    #[test]
    fn validate_rejects_disallowed_target() {
        let e = validate_nmap_args(&json!({"target": "8.8.8.8"})).unwrap_err();
        assert_eq!(e.code, "nmap.targetNotAllowed");
        assert_eq!(e.param("target"), Some("8.8.8.8"));
        let e = validate_nmap_args(&json!({})).unwrap_err();
        assert_eq!(e.code, "nmap.targetNotAllowed");
        assert_eq!(e.param("target"), Some("(kosong)"));
    }

    #[test]
    fn validate_rejects_bad_port_format() {
        for ports in ["80-", "abc", "80,,443", "80-443-22", ""] {
            let e = validate_nmap_args(&json!({"target": "localhost", "ports": ports})).unwrap_err();
            assert_eq!(e.code, "nmap.invalidPorts", "ports={ports}");
        }
    }

    #[test]
    fn validate_rejects_port_out_of_range() {
        for ports in ["0", "65536", "80,0", "99999"] {
            let e = validate_nmap_args(&json!({"target": "localhost", "ports": ports})).unwrap_err();
            assert_eq!(e.code, "nmap.portOutOfRange", "ports={ports}");
        }
        // Batas yang sah tetap lolos.
        assert!(validate_nmap_args(&json!({"target": "localhost", "ports": "1,65535"})).is_ok());
    }

    #[test]
    fn validate_rejects_too_many_ports() {
        let e = validate_nmap_args(&json!({"target": "localhost", "ports": "1-3000"})).unwrap_err();
        assert_eq!(e.code, "nmap.tooManyPorts");
        assert_eq!(e.param("max"), Some("2048"));
        // Tepat 2048 lolos.
        assert!(validate_nmap_args(&json!({"target": "localhost", "ports": "1-2048"})).is_ok());
    }

    #[test]
    fn count_ports_matches_ts_arithmetic() {
        assert_eq!(count_ports("80"), 1);
        assert_eq!(count_ports("1-1024"), 1024);
        assert_eq!(count_ports("80,443,8000-8010"), 13);
        assert_eq!(count_ports("10-5"), -4); // quirk TS: range terbalik negatif
    }

    #[test]
    fn build_args_with_and_without_service_scan() {
        assert_eq!(
            build_nmap_args(&NmapArgs { target: "localhost".into(), ports: "80".into(), service_scan: true }),
            vec!["-Pn", "-sT", "-T4", "-p", "80", "-sV", "localhost"]
        );
        assert_eq!(
            build_nmap_args(&NmapArgs { target: "example.com".into(), ports: "1-1024".into(), service_scan: false }),
            vec!["-Pn", "-sT", "-T4", "-p", "1-1024", "example.com"]
        );
    }

    #[test]
    fn parse_output_keeps_all_states() {
        let out = parse_nmap_output(
            "Nmap scan report for localhost\nPORT     STATE    SERVICE\n22/tcp   open     ssh\n80/tcp   filtered http\n443/tcp  closed   https\n53/udp   open     domain\nbukan baris port\n",
        );
        assert_eq!(out.len(), 4);
        assert_eq!(out[0].port, 22);
        assert_eq!(out[0].protocol, Protocol::Tcp);
        assert_eq!(out[0].state, "open");
        assert_eq!(out[0].service, "ssh");
        assert_eq!(out[3].protocol, Protocol::Udp);
        assert_eq!(out[3].service, "domain");
        assert!(parse_nmap_output("tidak ada port di sini\n").is_empty());
    }
}
