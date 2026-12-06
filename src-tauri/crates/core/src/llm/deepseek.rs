//! Provider DeepSeek — API OpenAI-compatible (murah, reasoning bagus).
//! Port `src/llm/providers/deepseek.ts`. Tanpa key → `LlmNotConfiguredError`.

use super::http::{post_json, DEFAULT_CLOUD_TIMEOUT};
use super::{GenerateOptions, LlmError, LlmProvider, ProviderId};

pub const DEFAULT_DEEPSEEK_MODEL: &str = "deepseek-chat";

pub fn resolve_deepseek_model(explicit: Option<&str>) -> String {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("DEEPSEEK_MODEL")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_DEEPSEEK_MODEL.to_string())
}

/// Provider DeepSeek — `url_override` dipakai test (stub lokal).
pub struct DeepseekProvider {
    pub url_override: Option<String>,
}

impl Default for DeepseekProvider {
    fn default() -> DeepseekProvider {
        DeepseekProvider { url_override: None }
    }
}

impl LlmProvider for DeepseekProvider {
    fn id(&self) -> ProviderId {
        ProviderId::Deepseek
    }

    fn generate(
        &self,
        prompt: &str,
        api_key: Option<&str>,
        opts: &GenerateOptions,
    ) -> Result<String, LlmError> {
        let api_key = match api_key {
            Some(k) if !k.is_empty() => k,
            _ => return Err(LlmError::NotConfigured(ProviderId::Deepseek)),
        };
        let model = resolve_deepseek_model(opts.model.as_deref());
        let url = match &self.url_override {
            Some(u) => u.clone(),
            None => "https://api.deepseek.com/chat/completions".to_string(),
        };
        let auth = format!("Bearer {api_key}");
        let data = post_json(
            "deepseek",
            &url,
            &[("Authorization", &auth)],
            &serde_json::json!({
                "model": model,
                "messages": [{ "role": "user", "content": prompt }],
                "temperature": opts.temperature.unwrap_or(0.2),
                "max_tokens": opts.max_tokens.unwrap_or(1024),
            }),
            DEFAULT_CLOUD_TIMEOUT,
        )?;
        let text = data
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_str())
            .unwrap_or("");
        if text.trim().is_empty() {
            return Err(LlmError::other("DeepSeek mengembalikan respons kosong."));
        }
        Ok(text.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::serve_once;
    use std::time::Duration;

    #[test]
    fn generate_parses_choice_and_sends_bearer() {
        let (base, rx, handle) = serve_once(
            200,
            r#"{"choices":[{"message":{"role":"assistant","content":"halo deepseek"}}]}"#,
        );
        let p = DeepseekProvider {
            url_override: Some(base + "/chat/completions"),
        };
        let out = p
            .generate("hi", Some("sk-test"), &GenerateOptions::default())
            .unwrap();
        assert_eq!(out, "halo deepseek");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(
            req.headers.get("authorization").map(String::as_str),
            Some("Bearer sk-test")
        );
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["model"], "deepseek-chat");
        assert_eq!(body["messages"][0]["role"], "user");
        assert_eq!(body["messages"][0]["content"], "hi");
        handle.join().unwrap();
    }

    #[test]
    fn generate_without_key_is_not_configured() {
        let p = DeepseekProvider::default();
        assert!(matches!(
            p.generate("hi", None, &GenerateOptions::default()).unwrap_err(),
            LlmError::NotConfigured(ProviderId::Deepseek)
        ));
    }

    #[test]
    fn generate_403_is_key_rejected() {
        let (base, _rx, handle) = serve_once(403, r#"{"error":"forbidden"}"#);
        let p = DeepseekProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert!(err.to_string().contains("menolak API key (HTTP 403)"));
        handle.join().unwrap();
    }

    #[test]
    fn generate_500_with_string_error_detail() {
        let (base, _rx, handle) = serve_once(500, r#"{"error":"mesin sibuk"}"#);
        let p = DeepseekProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(err.to_string(), "deepseek HTTP 500: mesin sibuk.");
        handle.join().unwrap();
    }

    #[test]
    fn generate_empty_content_is_error() {
        let (base, _rx, handle) = serve_once(200, r#"{"choices":[]}"#);
        let p = DeepseekProvider {
            url_override: Some(base),
        };
        let err = p
            .generate("hi", Some("k"), &GenerateOptions::default())
            .unwrap_err();
        assert_eq!(err.to_string(), "DeepSeek mengembalikan respons kosong.");
        handle.join().unwrap();
    }
}
