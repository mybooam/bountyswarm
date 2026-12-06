//! ApprovalStore — token persetujuan sekali pakai, port
//! `electron/mcp/approvals.ts`.
//!
//! Alur: Bos menyetujui di UI → main menerbitkan token yang TERIKAT pada
//! (tool, target, args persis) dan berlaku 10 menit → Executor menyertakan
//! token itu saat memanggil tool lewat MCP → server memverifikasi token
//! SEBELUM menjalankan apa pun, lalu menandai token terpakai.
//!
//! Token yang dicuri tidak berguna untuk tool/target/args lain, tidak bisa
//! dipakai dua kali, dan kedaluwarsa sendiri. Token TIDAK PERNAH ditulis
//! ke audit log — modul ini tidak memanggil audit sama sekali, dan
//! `Debug` untuk token sengaja tidak di-derive di mana pun.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// TTL default token — sama dengan TS (10 menit).
pub const DEFAULT_APPROVAL_TTL: Duration = Duration::from_secs(10 * 60);

/// JSON dengan kunci objek DIURUTKAN (rekursif, termasuk array) — port
/// `stableStringify` di TS. Dipakai untuk hash args supaya urutan kunci
/// yang berbeda tetap menghasilkan hash yang sama.
///
/// Catatan: angka di-serialisasi seperti `serde_json` (integer `1` tetap
/// `"1"`); argumen tool BountySwarm hanya berisi string/bool sehingga
/// perilaku ini identik dengan `JSON.stringify` JS untuk semua kasus nyata.
pub fn stable_stringify(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "null".to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        serde_json::Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(stable_stringify).collect();
            format!("[{}]", parts.join(","))
        }
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(*k).unwrap_or_else(|_| "\"\"".to_string()),
                        stable_stringify(&map[*k])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn random_token_hex() -> String {
    use rand::Rng;
    let bytes: [u8; 32] = rand::rng().random();
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

#[derive(Debug, Clone)]
struct Grant {
    tool: String,
    target: String,
    args_hash: String,
    expires_at: Instant,
    used: bool,
}

/// Token persetujuan sekali pakai — port `ApprovalStore` di TS.
#[derive(Debug, Default)]
pub struct ApprovalStore {
    grants: HashMap<String, Grant>,
}

impl ApprovalStore {
    pub fn new() -> Self {
        ApprovalStore {
            grants: HashMap::new(),
        }
    }

    /// Terbitkan token untuk (tool, target, args) dengan TTL default
    /// 10 menit. Token = 32 byte acak sebagai hex (64 karakter).
    pub fn issue(
        &mut self,
        tool: &str,
        target: &str,
        args: &serde_json::Value,
    ) -> String {
        self.issue_with_ttl(tool, target, args, DEFAULT_APPROVAL_TTL)
    }

    /// Terbitkan token dengan TTL eksplisit (dipakai test untuk
    /// kedaluwarsa cepat).
    pub fn issue_with_ttl(
        &mut self,
        tool: &str,
        target: &str,
        args: &serde_json::Value,
        ttl: Duration,
    ) -> String {
        let token = random_token_hex();
        self.grants.insert(
            token.clone(),
            Grant {
                tool: tool.to_string(),
                target: target.to_string(),
                args_hash: sha256_hex(&stable_stringify(args)),
                expires_at: Instant::now() + ttl,
                used: false,
            },
        );
        self.prune();
        token
    }

    /// Verifikasi + tandai terpakai. Sekali verify berhasil, token mati.
    /// Gagal bila: tidak ada / sudah dipakai / kedaluwarsa / tool-target
    /// tidak cocok / hash args tidak cocok.
    pub fn verify(
        &mut self,
        token: &str,
        tool: &str,
        target: &str,
        args: &serde_json::Value,
    ) -> bool {
        let Some(grant) = self.grants.get_mut(token) else {
            return false;
        };
        if grant.used {
            return false;
        }
        if Instant::now() > grant.expires_at {
            self.grants.remove(token);
            return false;
        }
        if grant.tool != tool || grant.target != target {
            return false;
        }
        if sha256_hex(&stable_stringify(args)) != grant.args_hash {
            return false;
        }
        grant.used = true;
        true
    }

    /// Hapus grant yang sudah dipakai / kedaluwarsa.
    pub fn prune(&mut self) {
        let now = Instant::now();
        self.grants
            .retain(|_, g| !g.used && now <= g.expires_at);
    }

    /// Jumlah grant yang masih tersimpan (dipakai test).
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.grants.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args() -> serde_json::Value {
        json!({"target": "localhost", "ports": "1-1024", "serviceScan": true})
    }

    #[test]
    fn token_is_64_hex_chars_and_unique() {
        let mut store = ApprovalStore::new();
        let t1 = store.issue("run_nmap", "localhost", &args());
        let t2 = store.issue("run_nmap", "localhost", &args());
        assert_eq!(t1.len(), 64);
        assert!(t1.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }

    #[test]
    fn verify_once_only() {
        let mut store = ApprovalStore::new();
        let token = store.issue("run_nmap", "localhost", &args());
        assert!(store.verify(&token, "run_nmap", "localhost", &args()));
        // Kedua kali → mati.
        assert!(!store.verify(&token, "run_nmap", "localhost", &args()));
    }

    #[test]
    fn verify_rejects_wrong_tool_target_args() {
        let mut store = ApprovalStore::new();
        let token = store.issue("run_nmap", "localhost", &args());
        assert!(!store.verify(&token, "run_nuclei", "localhost", &args()));
        assert!(!store.verify(&token, "run_nmap", "example.com", &args()));
        assert!(!store.verify(
            &token,
            "run_nmap",
            "localhost",
            &json!({"target": "localhost", "ports": "80", "serviceScan": true})
        ));
        assert!(!store.verify("token-tidak-ada", "run_nmap", "localhost", &args()));
        // Token masih hidup setelah percobaan gagal.
        assert!(store.verify(&token, "run_nmap", "localhost", &args()));
    }

    #[test]
    fn verify_rejects_expired_token() {
        let mut store = ApprovalStore::new();
        let token = store.issue_with_ttl(
            "run_nmap",
            "localhost",
            &args(),
            Duration::from_millis(1),
        );
        std::thread::sleep(Duration::from_millis(10));
        assert!(!store.verify(&token, "run_nmap", "localhost", &args()));
    }

    #[test]
    fn stable_stringify_ignores_key_order_nested() {
        let a = json!({"b": 1, "a": {"d": [1, {"z": true, "y": "x"}], "c": 2}});
        let b = json!({"a": {"c": 2, "d": [1, {"y": "x", "z": true}]}, "b": 1});
        assert_eq!(stable_stringify(&a), stable_stringify(&b));
        // Tapi urutan ARRAY tetap berarti.
        let c = json!({"a": [1, 2]});
        let d = json!({"a": [2, 1]});
        assert_ne!(stable_stringify(&c), stable_stringify(&d));
        // Bentuk kanoniknya sendiri.
        assert_eq!(stable_stringify(&json!({"b": 1, "a": 2})), "{\"a\":2,\"b\":1}");
        assert_eq!(stable_stringify(&json!(null)), "null");
        assert_eq!(stable_stringify(&json!("x")), "\"x\"");
    }

    #[test]
    fn prune_removes_used_and_expired() {
        let mut store = ApprovalStore::new();
        let used = store.issue("run_nmap", "localhost", &args());
        let expired = store.issue_with_ttl(
            "run_nmap",
            "localhost",
            &args(),
            Duration::from_millis(1),
        );
        let live = store.issue("run_nmap", "localhost", &args());
        assert!(store.verify(&used, "run_nmap", "localhost", &args()));
        std::thread::sleep(Duration::from_millis(10));
        // issue baru memicu prune.
        let _ = store.issue("run_nmap", "localhost", &args());
        assert_eq!(store.len(), 2); // live + yang baru
        assert!(!store.verify(&expired, "run_nmap", "localhost", &args()));
        assert!(store.verify(&live, "run_nmap", "localhost", &args()));
    }
}
