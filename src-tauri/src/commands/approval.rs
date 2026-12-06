//! Persetujuan interaktif + event pipeline + LLM per agen (Fase T7).
//!
//! Port `waitForApproval` / `emitAgentStatus` / `llmFor` di
//! `electron/main.ts`:
//! - `UiApprovalRequester`: saat pipeline butuh persetujuan, emit event
//!   `bounty:approval-request` ke frontend lalu tunggu jawaban lewat
//!   channel mpsc (dijawab command `resolve_approval`). Timeout 5 menit
//!   → ditolak, persis Electron. Token diterbitkan dari ApprovalStore
//!   yang dipakai bersama server MCP — tetap sekali pakai + terikat
//!   tool+target+args.
//! - `TauriEvents`: meneruskan stage pipeline + status agen ke renderer
//!   (`bounty:pipeline-stage` / `bounty:agent-status`).
//! - `AgentLlm`: `LlmGenerate` per agen (prioritas model, maxTokens,
//!   temperature 0.2, API key dari KeyVault).

use std::sync::Arc;
use std::time::Duration;

use bountyswarm_core::agents::executor::{ApprovalOutcome, ToolArgs};
use bountyswarm_core::agents::team::AgentId;
use bountyswarm_core::agents::PlanStep;
use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::keyvault::KeyVault;
use bountyswarm_core::llm::agent_models::priority_for;
use bountyswarm_core::llm::ollama::resolve_ollama_model;
use bountyswarm_core::llm::{generate_text, GenerateTextOptions, LlmError, LlmGenerate};
use bountyswarm_core::pipeline::{
    args_bound_target, ApprovalRequester, PipelineEvents, PipelineStage,
};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};

use super::{lock_or_recover, AppState, PendingApproval};

/// Timeout menunggu jawaban Bos — sama seperti Electron (5 menit).
pub const APPROVAL_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// Payload event `bounty:approval-request` — sama persis dengan
/// `ApprovalRequest` di `electron/preload.ts` (`requestId`, `stepId`,
/// `tool`, `target`, `args`).
#[derive(Debug, Clone, Serialize)]
pub struct ApprovalRequestPayload {
    #[serde(rename = "requestId")]
    pub request_id: String,
    #[serde(rename = "stepId")]
    pub step_id: String,
    pub tool: String,
    pub target: String,
    pub args: serde_json::Value,
}

/// Perbarui status satu agen di state (tanpa emit).
pub fn set_agent_status(state: &Arc<AppState>, agent: &str, status: &str) {
    let mut map = lock_or_recover(&state.agent_status);
    match agent {
        "planner" => map.planner = status.to_string(),
        "executor" => map.executor = status.to_string(),
        "analyst" => map.analyst = status.to_string(),
        "reporter" => map.reporter = status.to_string(),
        _ => {}
    }
}

/// Emit status agen saat ini ke renderer (`bounty:agent-status`).
pub fn emit_agent_status(app: &AppHandle, state: &Arc<AppState>) {
    let map = lock_or_recover(&state.agent_status).clone();
    let _ = app.emit("bounty:agent-status", map);
}

/// Hapus pending approval yang requestId-nya cocok (dipakai setelah
/// jawaban diterima / timeout). Bila requestId tidak cocok, tidak
/// terjadi apa-apa (fail closed — approval orang lain tidak tersentuh).
pub fn clear_pending_approval(state: &Arc<AppState>, request_id: &str) {
    let mut pending = lock_or_recover(&state.pending_approval);
    if let Some(p) = pending.as_ref() {
        if p.request_id == request_id {
            *pending = None;
        }
    }
}

/// ApprovalRequester interaktif: emit event ke frontend lalu tunggu
/// jawaban via channel (dijawab command `resolve_approval`).
pub struct UiApprovalRequester {
    pub app: AppHandle,
    pub state: Arc<AppState>,
}

impl UiApprovalRequester {
    pub fn new(app: AppHandle, state: Arc<AppState>) -> Self {
        Self { app, state }
    }
}

impl ApprovalRequester for UiApprovalRequester {
    fn request_approval(&mut self, step: &PlanStep, args: &ToolArgs) -> ApprovalOutcome {
        let tool_name = format!("run_{}", step.tool.as_str());
        let bound_target = args_bound_target(args);
        let user_data_dir = self.state.user_data_dir.clone();
        // ID request unik (32 hex dari 16 byte acak — cukup untuk
        // mencocokkan jawaban; Electron memakai UUID, bentuknya tidak
        // penting selama unik per request).
        let request_id = {
            let bytes: [u8; 16] = rand::random();
            bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
        };
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        {
            let mut pending = lock_or_recover(&self.state.pending_approval);
            if pending.is_some() {
                // Single-flight defensif (PipelineRunner juga menjaga
                // lewat approval_pending) — jangan timpa dialog orang.
                return ApprovalOutcome::denied();
            }
            *pending = Some(PendingApproval {
                request_id: request_id.clone(),
                sender: tx,
            });
        }
        audit(
            &user_data_dir,
            AuditEvent::ApprovalRequested,
            &json!({ "tool": tool_name, "target": bound_target, "args": args.to_json() }),
        );
        set_agent_status(&self.state, "executor", "waiting-approval");
        emit_agent_status(&self.app, &self.state);
        let _ = self.app.emit(
            "bounty:approval-request",
            ApprovalRequestPayload {
                request_id: request_id.clone(),
                step_id: step.id.clone(),
                tool: tool_name.clone(),
                target: bound_target.clone(),
                args: args.to_json(),
            },
        );
        let outcome = match rx.recv_timeout(APPROVAL_TIMEOUT) {
            Ok(true) => {
                audit(
                    &user_data_dir,
                    AuditEvent::ApprovalGranted,
                    &json!({ "requestId": request_id, "tool": tool_name, "target": bound_target }),
                );
                let token = {
                    let mut store = lock_or_recover(&self.state.approval_store);
                    store.issue(&tool_name, &bound_target, &args.to_json())
                };
                ApprovalOutcome::approved(token)
            }
            Ok(false) => {
                audit(
                    &user_data_dir,
                    AuditEvent::ApprovalDenied,
                    &json!({ "requestId": request_id, "tool": tool_name, "target": bound_target }),
                );
                ApprovalOutcome::denied()
            }
            Err(_) => {
                audit(
                    &user_data_dir,
                    AuditEvent::ApprovalDenied,
                    &json!({ "requestId": request_id, "reason": "timeout (5 menit tanpa jawaban)" }),
                );
                ApprovalOutcome::denied()
            }
        };
        clear_pending_approval(&self.state, &request_id);
        outcome
    }
}

/// PipelineEvents yang meneruskan stage + status agen ke renderer.
pub struct TauriEvents {
    pub app: AppHandle,
    pub state: Arc<AppState>,
}

impl TauriEvents {
    pub fn new(app: AppHandle, state: Arc<AppState>) -> Self {
        Self { app, state }
    }
}

impl PipelineEvents for TauriEvents {
    fn on_stage(&mut self, stage: PipelineStage, detail: &str) {
        let _ = self.app.emit(
            "bounty:pipeline-stage",
            json!({ "stage": stage.as_str(), "detail": detail }),
        );
    }

    fn on_agent_status(&mut self, agent: &str, status: &str) {
        set_agent_status(&self.state, agent, status);
        emit_agent_status(&self.app, &self.state);
    }
}

/// LLM per agen — port `llmFor` di `electron/main.ts`: prioritas model
/// per agen, model Ollama eksplisit, maxTokens reporter 2048 (lainnya
/// 1024), temperature 0.2, API key dari KeyVault.
pub struct AgentLlm {
    pub agent: AgentId,
    pub user_data_dir: std::path::PathBuf,
}

impl AgentLlm {
    pub fn new(agent: AgentId, user_data_dir: &std::path::Path) -> Self {
        Self {
            agent,
            user_data_dir: user_data_dir.to_path_buf(),
        }
    }
}

impl LlmGenerate for AgentLlm {
    fn generate(&self, prompt: &str) -> Result<String, LlmError> {
        let vault = KeyVault::with_keyring(&self.user_data_dir);
        let opts = GenerateTextOptions {
            priority: priority_for(self.agent),
            max_tokens: Some(if self.agent == AgentId::Reporter {
                2048
            } else {
                1024
            }),
            temperature: Some(0.2),
            model: Some(resolve_ollama_model()),
        };
        generate_text(prompt, &opts, &|id| {
            vault.get_api_key(id.as_str()).ok().flatten()
        })
        .map(|(_, text)| text)
    }
}
