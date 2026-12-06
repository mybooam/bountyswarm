//! LLM — router, provider, dan generateText (port `src/llm/`).
//!
//! Port setia dari TypeScript. Perbedaan yang disengaja: semua panggilan
//! SINKRON (ureq), karena core Rust ini tidak memakai async runtime.
//! LLM yang dipakai crew di-inject lewat trait [`LlmGenerate`] supaya
//! `run_planner_task` dkk. bisa diuji tanpa jaringan.
//!
//! Kunci API TIDAK PERNAH di-hardcode dan TIDAK PERNAH masuk pesan error.

use std::fmt;

pub mod agent_models;
pub mod claude;
pub mod deepseek;
pub mod gemini;
pub mod http;
pub mod ollama;

/// Provider LLM — sama dengan `ProviderId` di `src/llm/router.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderId {
    Gemini,
    Deepseek,
    Ollama,
    Claude,
}

impl ProviderId {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProviderId::Gemini => "gemini",
            ProviderId::Deepseek => "deepseek",
            ProviderId::Ollama => "ollama",
            ProviderId::Claude => "claude",
        }
    }

    pub fn from_str(s: &str) -> Option<ProviderId> {
        match s.to_ascii_lowercase().as_str() {
            "gemini" => Some(ProviderId::Gemini),
            "deepseek" => Some(ProviderId::Deepseek),
            "ollama" => Some(ProviderId::Ollama),
            "claude" => Some(ProviderId::Claude),
            _ => None,
        }
    }
}

impl fmt::Display for ProviderId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Satu percobaan provider yang gagal (untuk [`LlmError::AllFailed`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub provider: ProviderId,
    pub error: String,
}

/// Error LLM — pesan sama persis dengan TS (`router.ts`, `providers/http.ts`,
/// `providers/ollama.ts`) supaya router + UI menampilkan teks yang sama.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmError {
    /// Provider cloud tanpa key — sama dengan `LlmNotConfiguredError`.
    NotConfigured(ProviderId),
    /// Error HTTP provider — `message` sudah diformat seperti TS.
    Provider {
        provider: String,
        status: u16,
        message: String,
    },
    /// Semua provider di prioritas gagal — sama dengan `AllProvidersFailedError`.
    AllFailed { attempts: Vec<Attempt> },
    /// Pesan lain apa adanya (mis. "Gemini mengembalikan respons kosong.").
    Other(String),
}

impl LlmError {
    pub fn other(msg: impl Into<String>) -> LlmError {
        LlmError::Other(msg.into())
    }

    pub fn provider(provider: impl Into<String>, status: u16, message: impl Into<String>) -> LlmError {
        LlmError::Provider {
            provider: provider.into(),
            status,
            message: message.into(),
        }
    }
}

impl fmt::Display for LlmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LlmError::NotConfigured(p) => write!(
                f,
                "Provider {p} belum dikonfigurasi (Fase 2). Simpan API key di Pengaturan, atau jalankan Ollama lokal."
            ),
            LlmError::Provider { message, .. } => f.write_str(message),
            LlmError::AllFailed { attempts } => {
                let parts: Vec<String> = attempts
                    .iter()
                    .map(|a| format!("{} ({})", a.provider, a.error))
                    .collect();
                write!(f, "Semua provider gagal: {}", parts.join("; "))
            }
            LlmError::Other(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for LlmError {}

/// Opsi generate — sama dengan `GenerateOptions` + `model` di TS.
#[derive(Debug, Clone, Default)]
pub struct GenerateOptions {
    /// Urutan coba provider (dipakai router; diabaikan provider langsung).
    pub priority: Vec<ProviderId>,
    pub max_tokens: Option<u32>,
    /// f64 — sama dengan number JS (f32 membulatkan 0.2 menjadi 0.20000000298).
    pub temperature: Option<f64>,
    /// Model eksplisit — hanya dipakai Ollama (lihat `generate_text`).
    pub model: Option<String>,
}

/// Satu provider LLM — sama dengan antarmuka `LlmProvider` di TS.
pub trait LlmProvider {
    fn id(&self) -> ProviderId;
    fn generate(
        &self,
        prompt: &str,
        api_key: Option<&str>,
        opts: &GenerateOptions,
    ) -> Result<String, LlmError>;
}

/// LLM yang di-inject ke crew — sama dengan `llmGenerate` di `crew.ts`.
/// Implementasi blanket untuk closure supaya test bisa memakai closure.
pub trait LlmGenerate {
    fn generate(&self, prompt: &str) -> Result<String, LlmError>;
}

impl<F> LlmGenerate for F
where
    F: Fn(&str) -> Result<String, LlmError>,
{
    fn generate(&self, prompt: &str) -> Result<String, LlmError> {
        self(prompt)
    }
}

/// Logika routing murni — port `routeGenerate` di `src/llm/router.ts`.
/// Mencoba provider sesuai urutan; JANGAN berhenti di provider pertama
/// yang gagal; gagal semua → `AllFailed` berisi semua attempts.
pub fn route_generate(
    prompt: &str,
    priority: &[ProviderId],
    mut try_provider: impl FnMut(ProviderId, &str) -> Result<String, LlmError>,
) -> Result<(ProviderId, String), LlmError> {
    let mut attempts: Vec<Attempt> = Vec::new();
    for provider in priority {
        match try_provider(*provider, prompt) {
            Ok(text) => return Ok((*provider, text)),
            Err(err) => attempts.push(Attempt {
                provider: *provider,
                error: err.to_string(),
            }),
        }
    }
    Err(LlmError::AllFailed { attempts })
}

/// Registry provider default (endpoint sungguhan) — port `PROVIDERS`.
pub fn provider(id: ProviderId) -> Box<dyn LlmProvider> {
    match id {
        ProviderId::Gemini => Box::new(gemini::GeminiProvider::default()),
        ProviderId::Deepseek => Box::new(deepseek::DeepseekProvider::default()),
        ProviderId::Ollama => Box::new(ollama::OllamaProvider::default()),
        ProviderId::Claude => Box::new(claude::ClaudeProvider::default()),
    }
}

/// Opsi `generate_text` — port `GenerateTextOptions` di `generate.ts`.
pub struct GenerateTextOptions {
    pub priority: Vec<ProviderId>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    /// Model eksplisit — hanya untuk Ollama.
    pub model: Option<String>,
}

/// Port `generateText` — Ollama tanpa key; cloud ambil key lewat
/// `get_api_key` yang di-inject; model eksplisit hanya untuk Ollama.
pub fn generate_text(
    prompt: &str,
    opts: &GenerateTextOptions,
    get_api_key: &dyn Fn(ProviderId) -> Option<String>,
) -> Result<(ProviderId, String), LlmError> {
    generate_text_with(prompt, opts, get_api_key, &|id| provider(id))
}

/// Sama dengan `generate_text`, tapi registry provider bisa di-inject
/// (dipakai test dengan provider stub lokal).
pub fn generate_text_with(
    prompt: &str,
    opts: &GenerateTextOptions,
    get_api_key: &dyn Fn(ProviderId) -> Option<String>,
    lookup: &dyn Fn(ProviderId) -> Box<dyn LlmProvider>,
) -> Result<(ProviderId, String), LlmError> {
    let gen_opts = GenerateOptions {
        priority: opts.priority.clone(),
        max_tokens: opts.max_tokens,
        temperature: opts.temperature,
        model: opts.model.clone(),
    };
    route_generate(prompt, &opts.priority, |id, p| {
        let api_key = if id == ProviderId::Ollama {
            None
        } else {
            get_api_key(id)
        };
        let provider = lookup(id);
        // Model eksplisit hanya untuk Ollama — provider cloud memakai
        // model default-nya sendiri (env GEMINI_MODEL / dst.).
        let call_opts = GenerateOptions {
            model: if id == ProviderId::Ollama {
                gen_opts.model.clone()
            } else {
                None
            },
            ..gen_opts.clone()
        };
        provider.generate(p, api_key.as_deref(), &call_opts)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failing(_: &str) -> Result<String, LlmError> {
        Err(LlmError::other("boom"))
    }

    #[test]
    fn router_uses_first_provider_on_success() {
        let (id, text) = route_generate("hi", &[ProviderId::Gemini, ProviderId::Ollama], |p, _| {
            Ok(match p {
                ProviderId::Gemini => "gemini-ok".to_string(),
                _ => "other".to_string(),
            })
        })
        .unwrap();
        assert_eq!(id, ProviderId::Gemini);
        assert_eq!(text, "gemini-ok");
    }

    #[test]
    fn router_falls_back_to_next_on_error() {
        let (id, text) = route_generate("hi", &[ProviderId::Gemini, ProviderId::Ollama], |p, _| {
            if p == ProviderId::Gemini {
                failing("x")
            } else {
                Ok("ollama-ok".to_string())
            }
        })
        .unwrap();
        assert_eq!(id, ProviderId::Ollama);
        assert_eq!(text, "ollama-ok");
    }

    #[test]
    fn router_collects_all_attempts_on_total_failure() {
        let err = route_generate("hi", &[ProviderId::Gemini, ProviderId::Ollama], |_, _| {
            failing("boom")
        })
        .unwrap_err();
        match &err {
            LlmError::AllFailed { attempts } => {
                assert_eq!(attempts.len(), 2);
                assert_eq!(attempts[0].provider, ProviderId::Gemini);
                assert_eq!(attempts[1].provider, ProviderId::Ollama);
                assert!(attempts[0].error.contains("boom"));
            }
            other => panic!("error salah: {other}"),
        }
        assert!(err.to_string().starts_with("Semua provider gagal: "));
        assert!(err.to_string().contains("gemini (boom)"));
    }

    #[test]
    fn router_empty_priority_fails_with_no_attempts() {
        let err = route_generate("hi", &[], |_, _| Ok("x".to_string())).unwrap_err();
        assert_eq!(err.to_string(), "Semua provider gagal: ");
    }

    #[test]
    fn not_configured_message_is_verbatim() {
        let e = LlmError::NotConfigured(ProviderId::Claude);
        assert_eq!(
            e.to_string(),
            "Provider claude belum dikonfigurasi (Fase 2). Simpan API key di Pengaturan, atau jalankan Ollama lokal."
        );
    }

    #[test]
    fn provider_id_round_trips() {
        for (id, s) in [
            (ProviderId::Gemini, "gemini"),
            (ProviderId::Deepseek, "deepseek"),
            (ProviderId::Ollama, "ollama"),
            (ProviderId::Claude, "claude"),
        ] {
            assert_eq!(id.as_str(), s);
            assert_eq!(ProviderId::from_str(s), Some(id));
        }
        assert_eq!(ProviderId::from_str("codex"), None);
        assert_eq!(ProviderId::from_str("GEMINI"), Some(ProviderId::Gemini));
    }

    #[test]
    fn generate_text_passes_explicit_model_only_to_ollama() {
        // Provider stub mencatat opts.model yang diterimanya.
        let ollama_spy = std::sync::Arc::new(Spy {
            id: ProviderId::Ollama,
            seen: std::sync::Mutex::new(vec![]),
        });
        let o = ollama_spy.clone();
        let opts = GenerateTextOptions {
            priority: vec![ProviderId::Gemini, ProviderId::Ollama],
            max_tokens: None,
            temperature: None,
            model: Some("mymodel".to_string()),
        };
        // Gemini gagal (tanpa key) supaya router lanjut ke Ollama.
        let (id, _t) = generate_text_with(
            "hi",
            &opts,
            &|_| None,
            &|id| -> Box<dyn LlmProvider> {
                match id {
                    ProviderId::Gemini => Box::new(FailProvider),
                    ProviderId::Ollama => Box::new(SpyBox(o.clone())),
                    _ => Box::new(FailProvider),
                }
            },
        )
        .unwrap();
        assert_eq!(id, ProviderId::Ollama);
        // Spy Ollama harus menerima model eksplisit.
        let seen = ollama_spy.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].as_deref(), Some("mymodel"));
    }

    #[test]
    fn generate_text_passes_no_explicit_model_to_cloud() {
        let gemini_spy = std::sync::Arc::new(Spy {
            id: ProviderId::Gemini,
            seen: std::sync::Mutex::new(vec![]),
        });
        let g = gemini_spy.clone();
        let opts = GenerateTextOptions {
            priority: vec![ProviderId::Gemini],
            max_tokens: None,
            temperature: None,
            model: Some("mymodel".to_string()),
        };
        let (id, _) = generate_text_with(
            "hi",
            &opts,
            &|_| Some("k".to_string()),
            &|_| -> Box<dyn LlmProvider> { Box::new(SpyBox(g.clone())) },
        )
        .unwrap();
        assert_eq!(id, ProviderId::Gemini);
        let seen = gemini_spy.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0], None);
    }

    struct FailProvider;
    impl LlmProvider for FailProvider {
        fn id(&self) -> ProviderId {
            ProviderId::Gemini
        }
        fn generate(
            &self,
            _prompt: &str,
            _api_key: Option<&str>,
            _opts: &GenerateOptions,
        ) -> Result<String, LlmError> {
            Err(LlmError::NotConfigured(ProviderId::Gemini))
        }
    }

    struct SpyBox(std::sync::Arc<Spy>);
    impl LlmProvider for SpyBox {
        fn id(&self) -> ProviderId {
            self.0.id()
        }
        fn generate(
            &self,
            prompt: &str,
            api_key: Option<&str>,
            opts: &GenerateOptions,
        ) -> Result<String, LlmError> {
            self.0.generate(prompt, api_key, opts)
        }
    }

    struct Spy {
        id: ProviderId,
        seen: std::sync::Mutex<Vec<Option<String>>>,
    }
    impl LlmProvider for Spy {
        fn id(&self) -> ProviderId {
            self.id
        }
        fn generate(
            &self,
            _prompt: &str,
            _api_key: Option<&str>,
            opts: &GenerateOptions,
        ) -> Result<String, LlmError> {
            self.seen.lock().unwrap().push(opts.model.clone());
            Ok("ok".to_string())
        }
    }
}
