//! Helper HTTP bersama untuk provider cloud (Gemini / DeepSeek / Claude).
//! Port `src/llm/providers/http.ts`:
//! - Timeout (default 90 detik).
//! - Error HTTP diterjemahkan: 429 → rate limit, 401/403 → key ditolak,
//!   detail error dipotong 200 karakter.
//! - Kunci API TIDAK PERNAH ditulis ke log / pesan error.

use std::time::Duration;

use super::LlmError;

/// Timeout default provider cloud — sama dengan `postJson` TS (90 detik).
pub const DEFAULT_CLOUD_TIMEOUT: Duration = Duration::from_secs(90);

fn trunc200(s: &str) -> String {
    s.chars().take(200).collect()
}

/// Ambil `error.message` (bila objek) atau `error` (bila string) — sama
/// dengan logika `detail` di `postJson` TS.
fn error_detail(data: &serde_json::Value) -> String {
    match data.get("error") {
        Some(serde_json::Value::Object(obj)) => obj
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("")
            .to_string(),
        Some(serde_json::Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

/// Agent ureq dengan timeout global + status HTTP bukan error
/// (supaya body error bisa dibaca untuk `detail`).
/// ureq 3: `config_builder().build()` menghasilkan `Config`,
/// lalu `Agent::new_with_config`.
pub(crate) fn agent_with_timeout(timeout: Duration) -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build();
    ureq::Agent::new_with_config(config)
}

/// POST JSON dan kembalikan body JSON — port `postJson` TS.
pub fn post_json(
    provider: &str,
    url: &str,
    headers: &[(&str, &str)],
    body: &serde_json::Value,
    timeout: Duration,
) -> Result<serde_json::Value, LlmError> {
    let agent = agent_with_timeout(timeout);
    let body_str = serde_json::to_string(body).map_err(|e| LlmError::other(e.to_string()))?;
    let mut req = agent.post(url);
    req = req.header("Content-Type", "application/json");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut resp = match req.send(body_str) {
        Ok(r) => r,
        Err(ureq::Error::Timeout(_)) => {
            return Err(LlmError::provider(
                provider,
                0,
                format!("{provider} kehabisan waktu ({} detik).", timeout.as_secs()),
            ));
        }
        Err(e) => {
            return Err(LlmError::provider(
                provider,
                0,
                format!("{} tidak terjangkau: {}", provider, trunc200(&e.to_string())),
            ));
        }
    };
    let status = resp.status().as_u16();
    let text = match resp.body_mut().read_to_string() {
        Ok(t) => t,
        Err(e) => {
            return Err(LlmError::provider(
                provider,
                0,
                format!("{} tidak terjangkau: {}", provider, trunc200(&e.to_string())),
            ));
        }
    };
    let data: serde_json::Value = if text.trim().is_empty() {
        serde_json::Value::Null
    } else {
        match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => {
                return Err(LlmError::provider(
                    provider,
                    status,
                    format!("{provider} mengembalikan respons bukan-JSON (HTTP {status})."),
                ));
            }
        }
    };
    if !(200..300).contains(&status) {
        let detail = error_detail(&data);
        if status == 429 {
            return Err(LlmError::provider(
                provider,
                429,
                format!(
                    "{provider} rate limit (429){} — router akan mencoba model cadangan.",
                    if detail.is_empty() {
                        String::new()
                    } else {
                        format!(": {detail}")
                    }
                ),
            ));
        }
        if status == 401 || status == 403 {
            return Err(LlmError::provider(
                provider,
                status,
                format!(
                    "{provider} menolak API key (HTTP {status}). Periksa key yang tersimpan di Pengaturan."
                ),
            ));
        }
        return Err(LlmError::provider(
            provider,
            status,
            format!(
                "{provider} HTTP {status}{}.",
                if detail.is_empty() {
                    String::new()
                } else {
                    format!(": {}", trunc200(&detail))
                }
            ),
        ));
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{serve_once, serve_once_delayed};
    use std::time::Duration;

    const BODY: serde_json::Value = serde_json::Value::Null;

    #[test]
    fn post_json_success_returns_parsed_body() {
        let (base, _rx, handle) = serve_once(200, r#"{"a":1}"#);
        let out = post_json("prov", &base, &[], &BODY, Duration::from_secs(5)).unwrap();
        assert_eq!(out["a"], 1);
        handle.join().unwrap();
    }

    #[test]
    fn post_json_429_rate_limit_with_detail() {
        let (base, _rx, handle) = serve_once(429, r#"{"error":{"message":"Too many requests today"}}"#);
        let err = post_json("prov", &base, &[], &BODY, Duration::from_secs(5)).unwrap_err();
        assert!(matches!(err, LlmError::Provider { status: 429, .. }));
        assert_eq!(
            err.to_string(),
            "prov rate limit (429): Too many requests today — router akan mencoba model cadangan."
        );
        handle.join().unwrap();
    }

    #[test]
    fn post_json_401_key_rejected_without_detail_leak() {
        let (base, _rx, handle) = serve_once(401, r#"{"error":{"message":"bad key xyz"}}"#);
        let err = post_json("prov", &base, &[], &BODY, Duration::from_secs(5)).unwrap_err();
        // Pesan error TS tidak menyertakan detail untuk 401/403.
        assert_eq!(
            err.to_string(),
            "prov menolak API key (HTTP 401). Periksa key yang tersimpan di Pengaturan."
        );
        handle.join().unwrap();
    }

    #[test]
    fn post_json_500_string_error_detail_truncated() {
        let long = "x".repeat(500);
        let body = format!(r#"{{"error":"{long}"}}"#);
        let (base, _rx, handle) = serve_once(500, &body);
        let err = post_json("prov", &base, &[], &BODY, Duration::from_secs(5)).unwrap_err();
        // Detail dipotong tepat 200 karakter + titik penutup (TS: slice(0,200) + '.').
        assert_eq!(
            err.to_string(),
            format!("prov HTTP 500: {}.", "x".repeat(200))
        );
        handle.join().unwrap();
    }

    #[test]
    fn post_json_non_json_is_error() {
        let (base, _rx, handle) = serve_once(200, "ini bukan json");
        let err = post_json("prov", &base, &[], &BODY, Duration::from_secs(5)).unwrap_err();
        assert_eq!(
            err.to_string(),
            "prov mengembalikan respons bukan-JSON (HTTP 200)."
        );
        handle.join().unwrap();
    }

    #[test]
    fn post_json_unreachable() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let err = post_json(
            "prov",
            &format!("http://127.0.0.1:{port}"),
            &[],
            &BODY,
            Duration::from_secs(5),
        )
        .unwrap_err();
        assert!(err.to_string().starts_with("prov tidak terjangkau: "));
    }

    #[test]
    fn post_json_timeout() {
        let (base, _rx, _handle) =
            serve_once_delayed(200, r#"{"a":1}"#, Duration::from_secs(2));
        let err = post_json("prov", &base, &[], &BODY, Duration::from_millis(200)).unwrap_err();
        assert!(err.to_string().contains("kehabisan waktu"));
    }
}
