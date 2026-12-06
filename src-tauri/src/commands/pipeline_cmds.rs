//! Command pipeline — port handler `bounty:execute-command`,
//! `bounty:request-tool-run`, `bounty:run-full-scan`,
//! `bounty:get-agent-status`, `bounty:resolve-approval`,
//! `bounty:submit-report`, `bounty:get-ollama-status` dari
//! `electron/main.ts` (Fase T7).
//!
//! Pipeline core sinkron dan bisa berjalan menit-an, jadi command
//! yang menjalankan pipeline memakai `spawn_blocking` supaya tidak
//! memblokir runtime async Tauri. Command-command ini BELUM teruji
//! compile/run (app crate tidak bisa cargo check di sandbox, batasan
//! T1) — verifikasi di sini hanya struktural (rustfmt + verify script
//! + kontrak nama dengan bridge).

use std::sync::Arc;

use bountyswarm_core::agents::crew::run_planner_task;
use bountyswarm_core::agents::team::AgentId;
use bountyswarm_core::agents::{Plan, PlanSource, PlanStep};
use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::llm::ollama::{check_ollama_status, OllamaStatus};
use bountyswarm_core::pipeline::{
    scope_gate, validate_plan_payload, ApprovalMode, FullScanResult, McpExecutorDeps, PipelineDeps,
    ToolRunDeps,
};
use bountyswarm_core::scope::ScopeTool;
use bountyswarm_core::stores::history::FileScanRecorder;
use bountyswarm_core::tools::ToolError;
use bountyswarm_core::validate::is_valid_command;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, State};

use super::approval::{
    emit_agent_status, set_agent_status, AgentLlm, TauriEvents, UiApprovalRequester,
};
use super::keyvault::OkResponse;
use super::notifications::notify_scan_completed;
use super::{lock_or_recover, map_tool_error, AppState, CommandError};
use bountyswarm_core::pipeline::PreapprovedRequester;

/// Hasil `execute_command` — sama dengan handler Electron, KECUALI
/// `note`: Electron mengembalikan note yang sudah diterjemahkan;
/// command Rust mengembalikan `fallbackReason` mentah dan bridge
/// frontend yang menerjemahkan note-nya (katalog `main.planNote*`).
#[derive(Debug, Serialize)]
pub struct ExecuteCommandResponse {
    pub ok: bool,
    pub plan: Plan,
    pub source: PlanSource,
    pub scope: Vec<StepScope>,
    #[serde(rename = "fallbackReason", skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

/// Info scope per langkah rencana — port `StepScope` di preload.ts.
#[derive(Debug, Serialize)]
pub struct StepScope {
    #[serde(rename = "stepId")]
    pub step_id: String,
    pub allowed: bool,
    pub kind: String,
    pub program: Option<String>,
}

/// Hasil `submit_report` — simulasi, port handler Electron.
#[derive(Debug, Serialize)]
pub struct SubmitReportResponse {
    pub ok: bool,
    pub simulated: bool,
}

/// Jalankan pipeline penuh di thread blokir — dipakai `run_full_scan`,
/// `run_schedule_now`, dan ticker jadwal. `approval` menentukan jalur
/// persetujuan (interaktif = dialog UI, preapproved = token langsung).
pub fn run_full_scan_blocking(
    app: &AppHandle,
    state: &Arc<AppState>,
    target: &str,
    steps: &[PlanStep],
    approval: ApprovalMode,
) -> Result<FullScanResult, ToolError> {
    let user_data_dir = state.user_data_dir.clone();
    let programs = lock_or_recover(&state.scope).programs.clone();
    let mcp_url = lock_or_recover(&state.mcp_url).clone();
    let bearer = state.mcp_bearer_token.clone();
    let executor: McpExecutorDeps = match &approval {
        ApprovalMode::Interactive => McpExecutorDeps::new(
            Box::new(UiApprovalRequester::new(app.clone(), state.clone())),
            &mcp_url,
            &bearer,
        ),
        ApprovalMode::Preapproved { schedule_id, .. } => McpExecutorDeps::new(
            Box::new(PreapprovedRequester::new(
                &state.approval_store,
                schedule_id,
                &user_data_dir,
            )),
            &mcp_url,
            &bearer,
        ),
    };
    let deps = PipelineDeps {
        executor: Box::new(executor),
        analyst_llm: Box::new(AgentLlm::new(AgentId::Analyst, &user_data_dir)),
        reporter_llm: Box::new(AgentLlm::new(AgentId::Reporter, &user_data_dir)),
        events: Box::new(TauriEvents::new(app.clone(), state.clone())),
        recorder: Box::new(FileScanRecorder::new(&user_data_dir)),
        programs: &programs,
        user_data_dir: &user_data_dir,
        mcp_url: if mcp_url.is_empty() {
            None
        } else {
            Some(mcp_url.as_str())
        },
        approval,
    };
    state.pipeline_runner.run_scan_pipeline(target, steps, deps)
}

/// Kirim perintah tingkat tinggi Bos — Planner via LLM (fallback
/// template lokal), lalu info scope per langkah untuk UI.
#[tauri::command]
pub async fn execute_command(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    command: String,
) -> Result<ExecuteCommandResponse, CommandError> {
    if !is_valid_command(&command) {
        return Err(CommandError::coded(
            "app.commandInvalid",
            "Perintah tidak valid (3–2000 karakter, tanpa karakter kontrol).",
        ));
    }
    let text = command.trim().to_string();
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    audit(
        &user_data_dir,
        AuditEvent::BossCommand,
        &json!({ "command": text.chars().take(500).collect::<String>() }),
    );
    set_agent_status(&state, "planner", "working");
    emit_agent_status(&app, &state);
    let dir = user_data_dir.clone();
    // `text` masih dipakai lagi di bawah (audit PlannerPlanCreated),
    // jadi closure spawn_blocking mendapat salinannya sendiri.
    let planned_text = text.clone();
    let planned = tauri::async_runtime::spawn_blocking(move || {
        let llm = AgentLlm::new(AgentId::Planner, &dir);
        run_planner_task(&planned_text, &llm)
    })
    .await
    .map_err(|e| CommandError::raw("planner.failed", format!("Planner gagal: {e}")))?;
    if planned.source == PlanSource::TemplateFallback {
        audit(
            &user_data_dir,
            AuditEvent::PlannerLlmFailed,
            &json!({ "error": planned.fallback_reason.clone().unwrap_or_else(|| "unknown".to_string()) }),
        );
    }
    audit(
        &user_data_dir,
        AuditEvent::PlannerPlanCreated,
        &json!({ "command": text.chars().take(200).collect::<String>(), "steps": planned.plan.steps.len(), "source": match planned.source { PlanSource::Llm => "llm", PlanSource::TemplateFallback => "template-fallback" } }),
    );
    set_agent_status(&state, "planner", "done");
    emit_agent_status(&app, &state);
    // Info scope per langkah — supaya UI bisa memberi badge "dalam
    // scope / lokal / di luar scope" sebelum Bos menekan Jalankan.
    let programs = lock_or_recover(&state.scope).programs.clone();
    let scope = planned
        .plan
        .steps
        .iter()
        .map(|s| {
            if s.tool == bountyswarm_core::agents::ToolName::Manual {
                return StepScope {
                    step_id: s.id.clone(),
                    allowed: true,
                    kind: "manual".to_string(),
                    program: None,
                };
            }
            let tool = match s.tool {
                bountyswarm_core::agents::ToolName::Nmap => ScopeTool::Nmap,
                bountyswarm_core::agents::ToolName::Nuclei => ScopeTool::Nuclei,
                bountyswarm_core::agents::ToolName::Sqlmap => ScopeTool::Sqlmap,
                bountyswarm_core::agents::ToolName::Manual => unreachable!(),
            };
            let (allowed, kind, program) = scope_gate(&programs, &s.target, tool);
            StepScope {
                step_id: s.id.clone(),
                allowed,
                kind: kind.to_string(),
                program,
            }
        })
        .collect();
    Ok(ExecuteCommandResponse {
        ok: true,
        plan: planned.plan,
        source: planned.source,
        scope,
        fallback_reason: planned.fallback_reason,
    })
}

/// Jalankan seluruh pipeline: Executor → Analyst → Reporter.
#[tauri::command]
pub async fn run_full_scan(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    plan: serde_json::Value,
) -> Result<FullScanResult, CommandError> {
    let (target, steps) = validate_plan_payload(&plan).map_err(map_tool_error)?;
    let state = state.inner().clone();
    let app2 = app.clone();
    // `state` (Arc) masih dipakai lagi di bawah (notify_scan_completed),
    // jadi closure spawn_blocking mendapat clone Arc-nya sendiri.
    let state2 = Arc::clone(&state);
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_full_scan_blocking(&app2, &state2, &target, &steps, ApprovalMode::Interactive)
    })
    .await
    .map_err(|e| CommandError::raw("scan.failed", format!("Full scan gagal: {e}")))?
    .map_err(map_tool_error)?;
    // Notifikasi OS (T8): setelah pipeline sukses, bila diaktifkan
    // di pengaturan — judul/body sama seperti Electron.
    notify_scan_completed(
        &app,
        &state,
        &result.target,
        &result.analysis.findings,
        false,
        None,
    );
    Ok(result)
}

/// Jalankan satu langkah tool (menunggu persetujuan Bos di dialog UI).
#[tauri::command]
pub async fn request_tool_run(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    step_id: String,
    tool: String,
    target: String,
) -> Result<bountyswarm_core::agents::executor::ExecutorResult, CommandError> {
    let state = state.inner().clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let user_data_dir = state.user_data_dir.clone();
        let programs = lock_or_recover(&state.scope).programs.clone();
        let mcp_url = lock_or_recover(&state.mcp_url).clone();
        let bearer = state.mcp_bearer_token.clone();
        let executor = McpExecutorDeps::new(
            Box::new(UiApprovalRequester::new(app2.clone(), state.clone())),
            &mcp_url,
            &bearer,
        );
        let deps = ToolRunDeps {
            executor: Box::new(executor),
            events: Box::new(TauriEvents::new(app2, state.clone())),
            programs: &programs,
            user_data_dir: &user_data_dir,
            mcp_url: if mcp_url.is_empty() {
                None
            } else {
                Some(mcp_url.as_str())
            },
        };
        state
            .pipeline_runner
            .request_tool_run(&tool, &step_id, &target, deps)
    })
    .await
    .map_err(|e| CommandError::raw("toolrun.failed", format!("Tool run gagal: {e}")))?
    .map_err(map_tool_error)
}

/// Status 4 agen saat ini.
#[tauri::command]
pub fn get_agent_status(state: State<'_, Arc<AppState>>) -> super::AgentStatusMap {
    lock_or_recover(&state.agent_status).clone()
}

/// Jawab dialog persetujuan yang sedang tampil.
#[tauri::command]
pub fn resolve_approval(
    state: State<'_, Arc<AppState>>,
    request_id: String,
    approved: bool,
) -> Result<OkResponse, CommandError> {
    if request_id.is_empty() {
        return Err(CommandError::coded(
            "approval.invalidArgs",
            "requestId harus string tidak kosong.",
        ));
    }
    let mut pending = lock_or_recover(&state.pending_approval);
    let Some(p) = pending.take() else {
        return Err(CommandError::coded(
            "approval.notFound",
            "Tidak ada dialog persetujuan yang menunggu jawaban.",
        ));
    };
    if p.request_id != request_id {
        // Kembalikan — bukan approval yang dituju.
        *pending = Some(p);
        return Err(CommandError::coded(
            "approval.notFound",
            "Tidak ada dialog persetujuan yang menunggu jawaban.",
        ));
    }
    match p.sender.send(approved) {
        Ok(()) => Ok(OkResponse { ok: true }),
        Err(_) => Err(CommandError::coded(
            "approval.notFound",
            "Dialog persetujuan sudah kedaluwarsa (tidak ada yang menunggu jawaban).",
        )),
    }
}

/// Kirim draf laporan (simulasi — dicatat di audit log saja).
#[tauri::command]
pub fn submit_report(
    state: State<'_, Arc<AppState>>,
    markdown: String,
) -> Result<SubmitReportResponse, CommandError> {
    let len = markdown.chars().count();
    if markdown.trim().chars().count() < 50 || len > 100_000 {
        return Err(CommandError::coded(
            "report.invalidLength",
            "Draf laporan harus 50–100.000 karakter.",
        ));
    }
    audit(
        &state.user_data_dir,
        AuditEvent::ReportSubmitted,
        &json!({ "simulated": true, "length": len }),
    );
    Ok(SubmitReportResponse {
        ok: true,
        simulated: true,
    })
}

/// Ollama lokal: sedang berjalan? model apa saja yang terpasang?
/// (HTTP blokir ≤5 detik → dijalankan di spawn_blocking.)
#[tauri::command]
pub async fn get_ollama_status() -> OllamaStatus {
    tauri::async_runtime::spawn_blocking(check_ollama_status)
        .await
        .unwrap_or_else(|_| OllamaStatus {
            available: false,
            models: Vec::new(),
            model: bountyswarm_core::llm::ollama::resolve_ollama_model(),
            error: Some("Ollama error: status check dibatalkan.".to_string()),
        })
}
