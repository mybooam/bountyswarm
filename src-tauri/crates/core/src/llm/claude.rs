//! Provider Claude — dipakai Reporter bila ada kredit (opsional).
//! Port `src/llm/providers/claude.ts`. Tanpa key → `LlmNotConfiguredError`.

use super::http::{post_json, DEFAULT_CLOUD_TIMEOUT};
use super::{GenerateOptions, LlmError, LlmProvider, ProviderId};

pub const DEFAULT_CLAUDE_MODEL: &str = "claude-sonnet-4-5";

pub fn resolve_claude_model(explicit: Option<&str>) -> String {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("CLAUDE_MODEL")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_CLAUDE_MODEL.to_string())
}

/// Provider Claude — `url_override` dipakai test (stub lokal).
pub struct ClaudeProvider {
    pub url_override: Option<String>,
}

impl Default for ClaudeProvider {
    fn default() -> ClaudeProvider {
        ClaudeProvider { url_override: None }
    }
}

impl LlmProvider for ClaudeProvider {
    fn id(&self) -> ProviderId {
        ProviderId::Claude
    }

    fn generate(
        &self,
        prompt: &str,
        api_key: Option<&str>,
        opts: &GenerateOptions,
    ) -> Result<String, LlmError> {
        let api_key = match api_key {
            Some(k) if !k.is_empty() => k,
            _ => return Err(LlmError::NotConfigured(ProviderId::Claude)),
        };
        let model = resolve_claude_model(opts.model.as_deref());
        let url = match &self.url_override {
            Some(u) => u.clone(),
            None => "https://api.anthropic.com/v1/messages".to_string(),
        };
        let data = post_json(
            "claude",
            &url,
            &[
                ("x-api-key", api_key),
                ("anthropic-version", "2023-06-01"),
            ],
            &serde_json::json!({
                "model": model,
                "max_tokens": opts.max_tokens.unwrap_or(1024),
                "messages": [{ "role": "user", "content": prompt }],
            }),
            DEFAULT_CLOUD_TIMEOUT,
        )?;
        let text: String = data
            .get("content")
            .and_then(|c| c.as_array())
            .map(|blocks| {
                blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                    .filter_map(|b| b.get("text")?.as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        if text.trim().is_empty() {
            return Err(LlmError::other("Claude mengembalikan respons kosong."));
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::serve_once;
    use std::time::Duration;

    #[test]
    fn generate_parses_text_blocks_only() {
        let (base, rx, handle) = serve_once(
            200,
            r#"{"content":[{"type":"text","text":"halo "},{"type":"tool_use","text":"BUKAN"},{"type":"text","text":"claude"}]}"#,
        );
        let p = ClaudeProvider {
            url_override: Some(base + "/v1/messages"),
        };
        let out = p
            .generate("hi", Some("sk-ant-test"), &GenerateOptions::default())
            .unwrap();
        assert_eq!(out, "halo claude");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(
            req.headers.get("x-api-key").map(String::as_str),
            Some("sk-ant-test")
        );
        assert_eq!(
            req.headers.get("anthropic-version").map(String::as_str),
            Some("2023-06-01")
        );
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["model"], "claude-sonnet-4-5");
        assert_eq!(body["max_tokens"], 1024);
        handle.join().unwrap();
    }

    #[test]
    fn generate_without_key_is_not_configured() {
        let p = ClaudeProvider::default();
        assert!(matches!(
            p.generate("hi", None, &GenerateOptions::default()).unwrap_err(),
            LlmError::NotConfigured(ProviderId::Claude)
        ));
    }

    #[test]
    fn generate_empty_content_is_error() {
        let (base, _rx, handle) = serve_once(200, r#"{"content":[]}"#);
        let p = ClaudeProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(err.to_string(), "Claude mengembalikan respons kosong.");
        handle.join().unwrap();
    }
}
