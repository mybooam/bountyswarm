//! Provider Ollama — model lokal, tanpa API key, tanpa biaya.
//! Port `src/llm/providers/ollama.ts`.
//!
//! Perbedaan yang disengaja: pemetaan error koneksi memakai pesan ureq
//! ("Connection refused") sebagai padanan `ECONNREFUSED`/`fetch failed`
//! dari `fetch` Node — pesan akhir ke pengguna SAMA persis.

use std::time::Duration;

use serde::Serialize;

use super::{GenerateOptions, LlmError, LlmProvider, ProviderId};

pub const DEFAULT_OLLAMA_MODEL: &str = "llama3.1:8b";
pub const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";

/// Timeout generate Ollama — sama dengan TS (180 detik).
pub const OLLAMA_GENERATE_TIMEOUT: Duration = Duration::from_secs(180);
/// Timeout status Ollama — sama dengan TS (5 detik).
pub const OLLAMA_STATUS_TIMEOUT: Duration = Duration::from_secs(5);

pub fn resolve_ollama_model() -> String {
    std::env::var("OLLAMA_MODEL")
        .map(|v| v.trim().to_string())
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_OLLAMA_MODEL.to_string())
}

pub fn resolve_ollama_base_url() -> String {
    std::env::var("OLLAMA_BASE_URL")
        .map(|v| v.trim().to_string())
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_OLLAMA_BASE_URL.to_string())
}

fn msg_contains(haystack: &str, needle: &str) -> bool {
    haystack.to_ascii_lowercase().contains(needle)
}

/// Port `toErrorMessage` di TS — model di sini adalah model default
/// (TS memakai `resolveOllamaModel()`, bukan model eksplisit).
fn to_error_message(msg: &str, model: &str) -> String {
    if msg_contains(msg, "econnrefused")
        || msg_contains(msg, "fetch failed")
        || msg_contains(msg, "failed to fetch")
        || msg_contains(msg, "connection refused")
    {
        return "Tidak bisa terhubung ke Ollama di 127.0.0.1:11434. Jalankan `ollama serve` di mesin ini, lalu coba lagi."
            .to_string();
    }
    if msg_contains(msg, "timed out") {
        return format!(
            "Ollama kehabisan waktu ({model} mungkin masih memuat di CPU — coba lagi)."
        );
    }
    format!("Ollama error: {msg}")
}

/// POST helper Ollama — port `postJson` lokal di `ollama.ts`.
/// Mengembalikan pesan error yang SUDAH dipetakan seperti TS.
fn post_json(
    url: &str,
    body: &serde_json::Value,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    let agent = super::http::agent_with_timeout(timeout);
    let body_str = serde_json::to_string(body).unwrap_or_default();
    let mut req = agent.post(url);
    req = req.header("Content-Type", "application/json");
    let mut resp = match req.send(body_str) {
        Ok(r) => r,
        Err(ureq::Error::Timeout(_)) => {
            return Err(to_error_message("timed out", &resolve_ollama_model()));
        }
        Err(e) => return Err(to_error_message(&e.to_string(), &resolve_ollama_model())),
    };
    let status = resp.status().as_u16();
    let text = match resp.body_mut().read_to_string() {
        Ok(t) => t,
        Err(e) => return Err(to_error_message(&e.to_string(), &resolve_ollama_model())),
    };
    let data: serde_json::Value = if text.trim().is_empty() {
        serde_json::Value::Null
    } else {
        match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => {
                return Err(format!(
                    "Ollama mengembalikan respons bukan-JSON (HTTP {status})."
                ));
            }
        }
    };
    if !(200..300).contains(&status) {
        let detail = data
            .get("error")
            .and_then(|e| e.as_str())
            .map(str::to_string)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("HTTP {status}"));
        if status == 404 && detail.to_ascii_lowercase().contains("model") {
            return Err(format!(
                "Model tidak ditemukan di Ollama: {detail}. Jalankan `ollama pull <model>` dulu (model aktif: {}).",
                resolve_ollama_model()
            ));
        }
        return Err(format!("Ollama HTTP {status}: {detail}"));
    }
    Ok(data)
}

/// Status Ollama — port `checkOllamaStatus` di TS.
///
/// Serialize supaya command Tauri bisa mengembalikannya apa adanya
/// (field sama persis dengan `OllamaStatus` di `electron/preload.ts`:
/// `available`, `models`, `model`, `error?`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OllamaStatus {
    pub available: bool,
    pub models: Vec<String>,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn check_ollama_status() -> OllamaStatus {
    check_ollama_status_with_base(&resolve_ollama_base_url())
}

/// Sama dengan [`check_ollama_status`] tapi base URL bisa di-override
/// (dipakai test dengan stub lokal).
pub fn check_ollama_status_with_base(base_url: &str) -> OllamaStatus {
    let model = resolve_ollama_model();
    let agent = super::http::agent_with_timeout(OLLAMA_STATUS_TIMEOUT);
    let resp = agent.get(format!("{base_url}/api/tags")).call();
    match resp {
        Ok(mut r) => {
            let status = r.status().as_u16();
            if !(200..300).contains(&status) {
                return OllamaStatus {
                    available: false,
                    models: vec![],
                    model,
                    error: Some(format!("Ollama HTTP {status}")),
                };
            }
            let text = r.body_mut().read_to_string().unwrap_or_default();
            let data: serde_json::Value =
                serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
            let models: Vec<String> = data
                .get("models")
                .and_then(|m| m.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("name")?.as_str().map(str::to_string))
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            OllamaStatus {
                available: true,
                models,
                model,
                error: None,
            }
        }
        // Catatan: di TS, timeout status (abort 5 detik) TIDAK menghasilkan
        // pesan "timed out" — AbortError masuk cabang generik
        // "Ollama error: ...". Di Rust kami menyamakan perilaku itu:
        // Timeout di sini TIDAK dipetakan ke pesan timeout.
        Err(e) => OllamaStatus {
            available: false,
            models: vec![],
            model,
            error: Some(match &e {
                ureq::Error::Timeout(_) => format!("Ollama error: {e}"),
                _ => to_error_message(&e.to_string(), &resolve_ollama_model()),
            }),
        },
    }
}

/// Provider Ollama — `base_url` bisa di-override (test stub lokal).
pub struct OllamaProvider {
    base_url: String,
}

impl OllamaProvider {
    pub fn with_base_url(url: impl Into<String>) -> OllamaProvider {
        OllamaProvider {
            base_url: url.into(),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }
}

impl Default for OllamaProvider {
    fn default() -> OllamaProvider {
        OllamaProvider {
            base_url: resolve_ollama_base_url(),
        }
    }
}

impl LlmProvider for OllamaProvider {
    fn id(&self) -> ProviderId {
        ProviderId::Ollama
    }

    fn generate(
        &self,
        prompt: &str,
        _api_key: Option<&str>,
        opts: &GenerateOptions,
    ) -> Result<String, LlmError> {
        let model = opts
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(resolve_ollama_model);
        let body = serde_json::json!({
            "model": model,
            "prompt": prompt,
            "stream": false,
            "options": {
                "temperature": opts.temperature.unwrap_or(0.2),
                "num_predict": opts.max_tokens.unwrap_or(1024),
            }
        });
        let data = post_json(
            &format!("{}/api/generate", self.base_url),
            &body,
            OLLAMA_GENERATE_TIMEOUT,
        )
        .map_err(LlmError::Other)?;
        let text = data.get("response").and_then(|r| r.as_str()).unwrap_or("");
        if text.trim().is_empty() {
            return Err(LlmError::other("Ollama mengembalikan respons kosong."));
        }
        Ok(text.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::serve_once;

    #[test]
    fn defaults_match_typescript() {
        assert_eq!(DEFAULT_OLLAMA_MODEL, "llama3.1:8b");
        assert_eq!(DEFAULT_OLLAMA_BASE_URL, "http://127.0.0.1:11434");
        // Env tidak di-set di test ini (default sandbox) — bila env
        // OLLAMA_MODEL di-set di luar, test ini tetap memeriksa default
        // lewat konstanta di atas.
    }

    #[test]
    fn generate_returns_response_text() {
        let (base, rx, handle) = serve_once(
            200,
            r#"{"model":"llama3.1:8b","response":"halo dari ollama","done":true}"#,
        );
        let p = OllamaProvider::with_base_url(base);
        let out = p.generate("hi", None, &GenerateOptions::default()).unwrap();
        assert_eq!(out, "halo dari ollama");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/api/generate");
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["model"], "llama3.1:8b");
        assert_eq!(body["prompt"], "hi");
        assert_eq!(body["stream"], false);
        assert_eq!(body["options"]["temperature"], 0.2);
        assert_eq!(body["options"]["num_predict"], 1024);
        handle.join().unwrap();
    }

    #[test]
    fn generate_uses_explicit_model_and_options() {
        let (base, _rx, handle) = serve_once(200, r#"{"response":"ok"}"#);
        let p = OllamaProvider::with_base_url(base);
        let mut opts = GenerateOptions::default();
        opts.model = Some("qwen2.5:3b".to_string());
        opts.temperature = Some(0.7);
        opts.max_tokens = Some(10);
        let out = p.generate("hi", None, &opts).unwrap();
        assert_eq!(out, "ok");
        handle.join().unwrap();
    }

    #[test]
    fn generate_empty_response_is_error() {
        let (base, _rx, handle) = serve_once(200, r#"{"response":"   "}"#);
        let p = OllamaProvider::with_base_url(base);
        let err = p
            .generate("hi", None, &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(err.to_string(), "Ollama mengembalikan respons kosong.");
        handle.join().unwrap();
    }

    #[test]
    fn generate_404_model_message_tells_pull() {
        let (base, _rx, handle) = serve_once(404, r#"{"error":"model 'llama3.1:8b' not found"}"#);
        let p = OllamaProvider::with_base_url(base);
        let err = p
            .generate("hi", None, &GenerateOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("Model tidak ditemukan di Ollama"));
        assert!(err.to_string().contains("ollama pull <model>"));
        handle.join().unwrap();
    }

    #[test]
    fn generate_non_json_is_error() {
        let (base, _rx, handle) = serve_once(200, "bukan json{{{");
        let p = OllamaProvider::with_base_url(base);
        let err = p
            .generate("hi", None, &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "Ollama mengembalikan respons bukan-JSON (HTTP 200)."
        );
        handle.join().unwrap();
    }

    #[test]
    fn generate_connection_refused_message() {
        // Port yang pasti tidak mendengarkan (bind lalu tutup).
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let p = OllamaProvider::with_base_url(format!("http://127.0.0.1:{port}"));
        let err = p
            .generate("hi", None, &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "Tidak bisa terhubung ke Ollama di 127.0.0.1:11434. Jalankan `ollama serve` di mesin ini, lalu coba lagi."
        );
    }

    #[test]
    fn check_status_available_lists_models() {
        let (base, _rx, handle) = serve_once(
            200,
            r#"{"models":[{"name":"llama3.1:8b"},{"name":"qwen2.5:3b"},{"name":""}]}"#,
        );
        let st = check_ollama_status_with_base(&base);
        assert!(st.available);
        assert_eq!(st.models, vec!["llama3.1:8b", "qwen2.5:3b"]);
        assert!(st.error.is_none());
        handle.join().unwrap();
    }

    #[test]
    fn check_status_http_error() {
        let (base, _rx, handle) = serve_once(500, r#"{}"#);
        let st = check_ollama_status_with_base(&base);
        assert!(!st.available);
        assert_eq!(st.error.as_deref(), Some("Ollama HTTP 500"));
        handle.join().unwrap();
    }

    #[test]
    fn check_status_unreachable() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let st = check_ollama_status_with_base(&format!("http://127.0.0.1:{port}"));
        assert!(!st.available);
        assert!(st.error.unwrap().contains("Tidak bisa terhubung ke Ollama"));
    }
}
