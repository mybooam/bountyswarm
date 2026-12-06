//! Provider Gemini — free tier (Google AI Studio).
//! Port `src/llm/providers/gemini.ts`.
//!
//! Kunci dikirim lewat header `x-goog-api-key` (BUKAN query string —
//! supaya key tidak bocor ke log). Tanpa key → `LlmNotConfiguredError`.

use super::http::{post_json, DEFAULT_CLOUD_TIMEOUT};
use super::{GenerateOptions, LlmError, LlmProvider, ProviderId};

pub const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash";

pub fn resolve_gemini_model(explicit: Option<&str>) -> String {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("GEMINI_MODEL")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_GEMINI_MODEL.to_string())
}

/// Padanan `encodeURIComponent` untuk nama model di path URL.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*'
            | b'\'' | b'(' | b')' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Provider Gemini — `url_override` dipakai test (stub lokal) sebagai
/// URL lengkap yang di-POST (menggantikan endpoint Google).
pub struct GeminiProvider {
    pub url_override: Option<String>,
}

impl Default for GeminiProvider {
    fn default() -> GeminiProvider {
        GeminiProvider { url_override: None }
    }
}

impl LlmProvider for GeminiProvider {
    fn id(&self) -> ProviderId {
        ProviderId::Gemini
    }

    fn generate(
        &self,
        prompt: &str,
        api_key: Option<&str>,
        opts: &GenerateOptions,
    ) -> Result<String, LlmError> {
        let api_key = match api_key {
            Some(k) if !k.is_empty() => k,
            _ => return Err(LlmError::NotConfigured(ProviderId::Gemini)),
        };
        let model = resolve_gemini_model(opts.model.as_deref());
        let url = match &self.url_override {
            Some(u) => u.clone(),
            None => format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                encode_uri_component(&model)
            ),
        };
        let data = post_json(
            "gemini",
            &url,
            &[("x-goog-api-key", api_key)],
            &serde_json::json!({
                "contents": [{ "parts": [{ "text": prompt }] }],
                "generationConfig": {
                    "temperature": opts.temperature.unwrap_or(0.2),
                    "maxOutputTokens": opts.max_tokens.unwrap_or(1024),
                }
            }),
            DEFAULT_CLOUD_TIMEOUT,
        )?;
        let text: String = data
            .get("candidates")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("content"))
            .and_then(|c| c.get("parts"))
            .and_then(|p| p.as_array())
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|p| p.get("text")?.as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        if text.trim().is_empty() {
            return Err(LlmError::other("Gemini mengembalikan respons kosong."));
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::serve_once;
    use std::time::Duration;

    fn ok_body() -> &'static str {
        r#"{"candidates":[{"content":{"parts":[{"text":"halo"},{"text":" gemini"}]}}]}"#
    }

    #[test]
    fn generate_parses_parts_and_sends_header_not_query() {
        let (base, rx, handle) = serve_once(200, ok_body());
        let p = GeminiProvider {
            url_override: Some(base + "/v1beta/models/x:generateContent"),
        };
        let out = p
            .generate("hi", Some("kunci-rahasia"), &GenerateOptions::default())
            .unwrap();
        assert_eq!(out, "halo gemini");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.method, "POST");
        // Key lewat header, BUKAN query string (tidak bocor ke log).
        assert!(!req.path.contains("kunci-rahasia"));
        assert_eq!(
            req.headers.get("x-goog-api-key").map(String::as_str),
            Some("kunci-rahasia")
        );
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["contents"][0]["parts"][0]["text"], "hi");
        assert_eq!(body["generationConfig"]["temperature"], 0.2);
        assert_eq!(body["generationConfig"]["maxOutputTokens"], 1024);
        handle.join().unwrap();
    }

    #[test]
    fn generate_without_key_is_not_configured() {
        let p = GeminiProvider::default();
        let err = p
            .generate("hi", None, &GenerateOptions::default())
            .unwrap_err();
        assert!(matches!(err, LlmError::NotConfigured(ProviderId::Gemini)));
        let err2 = p
            .generate("hi", Some(""), &GenerateOptions::default())
            .unwrap_err();
        assert!(matches!(err2, LlmError::NotConfigured(ProviderId::Gemini)));
    }

    #[test]
    fn generate_empty_response_is_error() {
        let (base, _rx, handle) = serve_once(200, r#"{"candidates":[]}"#);
        let p = GeminiProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(err.to_string(), "Gemini mengembalikan respons kosong.");
        handle.join().unwrap();
    }

    #[test]
    fn generate_429_is_rate_limit() {
        let (base, _rx, handle) = serve_once(429, r#"{"error":{"message":"Quota exceeded"}}"#);
        let p = GeminiProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("rate limit (429)"));
        assert!(err.to_string().contains("Quota exceeded"));
        assert!(err.to_string().contains("router akan mencoba model cadangan"));
        handle.join().unwrap();
    }

    #[test]
    fn generate_401_is_key_rejected() {
        let (base, _rx, handle) = serve_once(401, r#"{"error":{"message":"API key not valid"}}"#);
        let p = GeminiProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("menolak API key (HTTP 401)"));
        assert!(!err.to_string().contains("API key not valid"));
        handle.join().unwrap();
    }

    #[test]
    fn generate_non_json_is_error() {
        let (base, _rx, handle) = serve_once(200, "bukan json{{{");
        let p = GeminiProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert!(err
            .to_string()
            .contains("mengembalikan respons bukan-JSON (HTTP 200)"));
        handle.join().unwrap();
    }

    #[test]
    fn encode_uri_component_leaves_model_names_alone() {
        assert_eq!(encode_uri_component("gemini-2.5-flash"), "gemini-2.5-flash");
        assert_eq!(encode_uri_component("a b/c"), "a%20b%2Fc");
    }
}
