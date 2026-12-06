//! Pipeline full-scan — port `runScanPipeline` / `runScanPipelineInner` /
//! `request-tool-run` / `validatePlanPayload` di `electron/main.ts`.
//!
//! Alur: Executor → Analyst → Reporter, lalu rekam ke riwayat
//! (best-effort) — notifikasi OS TIDAK di-port di sini (concern app
//! crate / Tauri, dicatat sebagai ditunda).
//!
//! Semua efek samping di-inject lewat trait supaya bisa diuji tanpa
//! Tauri/OS/UI:
//! - `ExecutorDeps` (T5) — persetujuan + pemanggilan tool.
//! - `LlmGenerate` (T4) — LLM untuk Analyst/Reporter.
//! - `PipelineEvents` — stage + status agen (di app crate diteruskan ke
//!   renderer; di test memakai perekam).
//! - `ScanRecorder` — rekam riwayat (di app crate memakai store file;
//!   di test memakai stub yang bisa dibuat gagal).
//! - `ApprovalRequester` — cara meminta persetujuan Bos. Implementasi
//!   interaktif (dialog UI) tinggal di app crate; implementasi
//!   preapproved (jadwal) ada di sini (`PreapprovedRequester`).
//!
//! Core sinkron (tanpa async runtime) — sama seperti modul core lain.
//! Error membawa KODE string (konvensi core); terjemahan ke bahasa aktif
//! dilakukan lapisan command dari katalog yang sama.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::agents::crew::{run_analyst_task, run_reporter_task};
use crate::agents::executor::{
    run_executor_step, ApprovalOutcome, ExecutorDeps, ExecutorResult, ExecutorStatus,
};
use crate::agents::{
    AnalysisResult, PlanStep, ReportResult, ToolName, ToolResultInput,
};
use crate::audit::{audit, AuditEvent};
use crate::llm::LlmGenerate;
use crate::mcp::approvals::ApprovalStore;
use crate::scope::{check_scope, host_of_target, ProgramScope, ScopeCheck, ScopeTool};
use crate::tools::nuclei::validate_nuclei_args;
use crate::tools::sqlmap::validate_sqlmap_args;
use crate::tools::ToolError;
use crate::validate::is_allowed_target;

/// Tahap pipeline — sama dengan `stage` di event `bounty:pipeline-stage`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipelineStage {
    Executor,
    Analyst,
    Reporter,
    Done,
}

impl PipelineStage {
    pub fn as_str(&self) -> &'static str {
        match self {
            PipelineStage::Executor => "executor",
            PipelineStage::Analyst => "analyst",
            PipelineStage::Reporter => "reporter",
            PipelineStage::Done => "done",
        }
    }
}

/// Event pipeline (stage + status agen) — port pengiriman
/// `bounty:pipeline-stage` + `bounty:agent-status` di main.ts.
/// Implementasi app crate meneruskannya ke renderer.
pub trait PipelineEvents {
    fn on_stage(&mut self, stage: PipelineStage, detail: &str);
    fn on_agent_status(&mut self, agent: &str, status: &str);
}

/// Perekam riwayat scan — port `appendScan` (best-effort). Gagal
/// mencatat TIDAK BOLEH menggagalkan scan yang sudah selesai.
pub trait ScanRecorder {
    fn record(&mut self, record: &ScanRecord) -> Result<(), String>;
}

/// Cara meminta persetujuan Bos untuk satu langkah — port `waitForApproval`
/// (interaktif) dan `makeScheduledExecutorDeps` (preapproved) di main.ts.
/// Implementasi interaktif (dialog UI) tinggal di app crate.
pub trait ApprovalRequester {
    fn request_approval(
        &mut self,
        step: &PlanStep,
        args: &crate::agents::executor::ToolArgs,
    ) -> ApprovalOutcome;
}

/// Persetujuan preapproved (jadwal): persetujuan Bos sudah diberikan saat
/// jadwal dibuat/diaktifkan (target + tool terkunci di jadwal), jadi token
/// diterbitkan langsung dari ApprovalStore — tetap sekali pakai, tetap
/// terikat tool+target+args, tetap diverifikasi server MCP persis seperti
/// persetujuan interaktif. Tidak ada dialog UI di jalur ini.
pub struct PreapprovedRequester<'a> {
    store: &'a Mutex<ApprovalStore>,
    schedule_id: String,
    user_data_dir: std::path::PathBuf,
}

impl<'a> PreapprovedRequester<'a> {
    pub fn new(
        store: &'a Mutex<ApprovalStore>,
        schedule_id: &str,
        user_data_dir: &Path,
    ) -> Self {
        PreapprovedRequester {
            store,
            schedule_id: schedule_id.to_string(),
            user_data_dir: user_data_dir.to_path_buf(),
        }
    }
}

impl ApprovalRequester for PreapprovedRequester<'_> {
    fn request_approval(
        &mut self,
        step: &PlanStep,
        args: &crate::agents::executor::ToolArgs,
    ) -> ApprovalOutcome {
        let tool_name = format!("run_{}", step.tool.as_str());
        let bound_target = args_bound_target(args);
        audit(
            &self.user_data_dir,
            AuditEvent::ApprovalGranted,
            &serde_json::json!({
                "tool": tool_name,
                "target": bound_target,
                "scheduleId": self.schedule_id,
                "preapproved": true,
            }),
        );
        let token = {
            let mut store = self.store.lock().unwrap_or_else(|p| p.into_inner());
            store.issue(&tool_name, &bound_target, &args.to_json())
        };
        ApprovalOutcome::approved(token)
    }
}

/// Target pengikat token = nilai yang sudah dinormalisasi validator
/// (nmap: host lowercase; nuclei/sqlmap: URL) — BUKAN string mentah dari
/// rencana, supaya hash approval di server selalu cocok dengan boundArgs
/// hasil validasi di sana. Sama seperti `waitForApproval` di main.ts.
pub fn args_bound_target(args: &crate::agents::executor::ToolArgs) -> String {
    use crate::agents::executor::ToolArgs;
    match args {
        ToolArgs::Nmap(a) => a.target.clone(),
        ToolArgs::Nuclei(a) => a.target_url.clone(),
        ToolArgs::Sqlmap(a) => a.target_url.clone(),
    }
}

/// ExecutorDeps yang memanggil tool lewat MCP client — port
/// `makeExecutorDeps` di main.ts: `requestApproval` didelegasikan ke
/// `ApprovalRequester` yang di-inject, `callTool` memakai
/// `call_mcp_tool` dan memetakan bentuk hasil per tool (nmap ->
/// openPorts; nuclei -> findings; sqlmap -> vulnerable+findings).
pub struct McpExecutorDeps<'a> {
    approval: Box<dyn ApprovalRequester + 'a>,
    mcp_url: String,
    bearer_token: String,
}

impl<'a> McpExecutorDeps<'a> {
    pub fn new(
        approval: Box<dyn ApprovalRequester + 'a>,
        mcp_url: &str,
        bearer_token: &str,
    ) -> Self {
        McpExecutorDeps {
            approval,
            mcp_url: mcp_url.to_string(),
            bearer_token: bearer_token.to_string(),
        }
    }
}

impl ExecutorDeps for McpExecutorDeps<'_> {
    fn request_approval(
        &mut self,
        step: &PlanStep,
        args: &crate::agents::executor::ToolArgs,
    ) -> ApprovalOutcome {
        self.approval.request_approval(step, args)
    }

    fn call_tool(
        &mut self,
        tool: &str,
        args: serde_json::Value,
        approval_token: &str,
    ) -> Result<crate::agents::executor::ToolCallResult, ToolError> {
        use crate::agents::executor::ToolCallResult;
        let mut args = args;
        if let Some(obj) = args.as_object_mut() {
            obj.insert(
                "approvalToken".to_string(),
                serde_json::Value::String(approval_token.to_string()),
            );
        }
        let out = crate::mcp::client::call_mcp_tool(&self.mcp_url, &self.bearer_token, tool, &args)?;
        // Server mengembalikan error tool sebagai result isError:true
        // dengan text JSON {error, code, params} — client sudah
        // melemparkannya sebagai ToolError berkode (lihat client.rs).
        // Di sini `out` adalah hasil tool yang sukses.
        let mut result = ToolCallResult {
            ok: true,
            ..Default::default()
        };
        if let Some(ports) = out.get("openPorts").and_then(|v| v.as_array()) {
            result.open_ports = ports
                .iter()
                .filter_map(|p| serde_json::from_value(p.clone()).ok())
                .collect();
        }
        if tool == "run_nuclei" {
            if let Some(findings) = out.get("findings").and_then(|v| v.as_array()) {
                result.nuclei_findings = findings
                    .iter()
                    .filter_map(|f| serde_json::from_value(f.clone()).ok())
                    .collect();
            }
        }
        if tool == "run_sqlmap" {
            let findings = out
                .get("findings")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|f| serde_json::from_value(f.clone()).ok())
                        .collect()
                })
                .unwrap_or_default();
            result.sqlmap_result = Some(crate::agents::SqlmapResult {
                vulnerable: out
                    .get("vulnerable")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                findings,
            });
        }
        result.raw_output = out
            .get("rawOutput")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        Ok(result)
    }
}

/// Mode persetujuan pipeline — interaktif (dialog UI per langkah) atau
/// preapproved (jadwal; token diterbitkan langsung).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalMode {
    Interactive,
    Preapproved {
        schedule_id: String,
        schedule_name: Option<String>,
    },
}

/// Temuan ramping untuk riwayat — port `ScanFinding` di
/// `src/history/scanHistory.ts` (hanya title/severity/confidence).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SlimFinding {
    pub title: String,
    pub severity: crate::agents::Severity,
    pub confidence: crate::agents::Confidence,
}

/// Ringkasan satu langkah di riwayat — port `ScanStepSummary`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScanStepSummary {
    #[serde(rename = "stepId")]
    pub step_id: String,
    pub tool: String,
    pub target: String,
    pub status: String, // 'ok' | 'error' | 'denied'
}

/// Satu full-scan yang selesai — port `ScanRecord` di
/// `src/history/scanHistory.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScanRecord {
    pub id: String,
    #[serde(rename = "createdAt")]
    pub created_at: i64,
    pub target: String,
    /// Handle program scope, atau null bila scan lokal.
    pub program: Option<String>,
    /// ID jadwal yang memicu scan ini, atau null bila manual.
    #[serde(rename = "scheduleId", skip_serializing_if = "Option::is_none")]
    pub schedule_id: Option<String>,
    /// 'llm' | 'template-fallback' — sumber laporan yang dipakai.
    pub source: crate::agents::PlanSource,
    pub steps: Vec<ScanStepSummary>,
    pub findings: Vec<SlimFinding>,
    pub discarded: Vec<crate::agents::DiscardedFinding>,
    #[serde(rename = "reportMarkdown")]
    pub report_markdown: String,
}

/// Hasil pipeline penuh — port return `runScanPipeline` di main.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FullScanResult {
    pub ok: bool,
    pub target: String,
    #[serde(rename = "executorResults")]
    pub executor_results: Vec<ExecutorResult>,
    pub analysis: AnalysisResult,
    pub report: ReportResult,
}

/// Dependensi pipeline yang di-inject.
pub struct PipelineDeps<'a> {
    pub executor: Box<dyn ExecutorDeps + 'a>,
    pub analyst_llm: Box<dyn LlmGenerate + 'a>,
    pub reporter_llm: Box<dyn LlmGenerate + 'a>,
    pub events: Box<dyn PipelineEvents + 'a>,
    pub recorder: Box<dyn ScanRecorder + 'a>,
    pub programs: &'a [ProgramScope],
    pub user_data_dir: &'a Path,
    /// URL MCP server — None berarti server belum jalan (TS: `mcpUrl`
    /// kosong → `mcp.notRunning`).
    pub mcp_url: Option<&'a str>,
    pub approval: ApprovalMode,
}

/// Dependensi satu langkah tool — port handler `bounty:request-tool-run`.
pub struct ToolRunDeps<'a> {
    pub executor: Box<dyn ExecutorDeps + 'a>,
    pub events: Box<dyn PipelineEvents + 'a>,
    pub programs: &'a [ProgramScope],
    pub user_data_dir: &'a Path,
    pub mcp_url: Option<&'a str>,
}

/// Gerbang scope (Fase 6) — port `scopeGate` di main.ts. Dipanggil
/// SEBELUM persetujuan diminta.
pub fn scope_gate(
    programs: &[ProgramScope],
    target: &str,
    tool: ScopeTool,
) -> (bool, &'static str, Option<String>) {
    match check_scope(programs, &host_of_target(target), tool) {
        ScopeCheck::Local => (true, "local", None),
        ScopeCheck::Program(p) => (true, "program", Some(p.handle)),
        ScopeCheck::Denied => (false, "denied", None),
    }
}

fn scope_tool_of_step(step: &PlanStep) -> Option<ScopeTool> {
    match step.tool {
        ToolName::Nmap => Some(ScopeTool::Nmap),
        ToolName::Nuclei => Some(ScopeTool::Nuclei),
        ToolName::Sqlmap => Some(ScopeTool::Sqlmap),
        ToolName::Manual => None,
    }
}

/// Audit hasil satu langkah — port `auditExecutorResult` di main.ts.
pub fn audit_executor_result(user_data_dir: &Path, step: &PlanStep, result: &ExecutorResult) {
    let tool_name = format!("run_{}", step.tool.as_str());
    match result.status {
        ExecutorStatus::Done => {
            let findings = match step.tool {
                ToolName::Nuclei => result.nuclei_findings.len(),
                ToolName::Sqlmap => result
                    .sqlmap_result
                    .as_ref()
                    .map(|r| r.findings.len())
                    .unwrap_or(0),
                _ => 0,
            };
            audit(
                user_data_dir,
                AuditEvent::ToolCalled,
                &serde_json::json!({
                    "tool": tool_name,
                    "target": step.target,
                    "openPorts": result.open_ports.len(),
                    "findings": findings,
                }),
            );
        }
        ExecutorStatus::Denied => {
            audit(
                user_data_dir,
                AuditEvent::ToolBlockedNoApproval,
                &serde_json::json!({ "tool": tool_name, "target": step.target }),
            );
        }
        ExecutorStatus::Skipped => {}
        ExecutorStatus::Failed => {
            audit(
                user_data_dir,
                AuditEvent::Error,
                &serde_json::json!({
                    "tool": tool_name,
                    "target": step.target,
                    "status": result.status.as_str(),
                    "error": result.error.clone().unwrap_or_else(|| "unknown".to_string()),
                }),
            );
        }
    }
}

/// Satu pipeline full-scan berjalan dalam satu waktu (guard
/// `pipelineRunning` di main.ts). Instance ini dipegang app crate
/// (satu instance per proses, seperti TS); guard per-instance supaya
/// test paralel tidak saling mengganggu.
pub struct PipelineRunner {
    running: AtomicBool,
    /// Satu dialog persetujuan dalam satu waktu (port `pendingApproval`).
    approval_pending: AtomicBool,
}

impl PipelineRunner {
    pub fn new() -> Self {
        PipelineRunner {
            running: AtomicBool::new(false),
            approval_pending: AtomicBool::new(false),
        }
    }

    /// Apakah ada pipeline yang sedang berjalan (guard single-flight).
    /// Dipakai ticker jadwal untuk melewati tick tanpa mengantre run.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// Jalankan full-scan: Executor → Analyst → Reporter, lalu rekam ke
    /// riwayat (best-effort). Langkah `manual` disaring di depan (sama
    /// seperti `run-full-scan` yang mem-filter sebelum memanggil
    /// pipeline). Mengembalikan error `scan.alreadyRunning` bila pipeline
    /// lain sedang jalan, atau `mcp.notRunning` bila URL MCP kosong.
    pub fn run_scan_pipeline(
        &self,
        target: &str,
        tool_steps: &[PlanStep],
        deps: PipelineDeps,
    ) -> Result<FullScanResult, ToolError> {
        if self
            .running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(ToolError::new("scan.alreadyRunning"));
        }
        let result = self.run_scan_pipeline_inner(target, tool_steps, deps);
        self.running.store(false, Ordering::SeqCst);
        result
    }

    fn run_scan_pipeline_inner(
        &self,
        target: &str,
        tool_steps: &[PlanStep],
        deps: PipelineDeps,
    ) -> Result<FullScanResult, ToolError> {
        if deps.mcp_url.is_none_or(|u| u.is_empty()) {
            return Err(ToolError::new("mcp.notRunning"));
        }
        let PipelineDeps {
            mut executor,
            analyst_llm,
            reporter_llm,
            mut events,
            mut recorder,
            programs,
            user_data_dir,
            approval,
            ..
        } = deps;
        // Saring langkah manual (bukan tool) — sama seperti run-full-scan.
        let tool_steps: Vec<&PlanStep> = tool_steps
            .iter()
            .filter(|s| s.tool != ToolName::Manual)
            .collect();

        events.on_agent_status("executor", "working");
        events.on_stage(
            PipelineStage::Executor,
            &format!("{} langkah tool", tool_steps.len()),
        );
        let mut executor_results: Vec<ExecutorResult> = Vec::new();
        for step in &tool_steps {
            let scope_tool = scope_tool_of_step(step).expect("tool step bukan manual");
            let (allowed, _, _) = scope_gate(programs, &step.target, scope_tool);
            if !allowed {
                let denied = ExecutorResult {
                    status: ExecutorStatus::Denied,
                    step_id: step.id.clone(),
                    ok: false,
                    code: Some("scope.outOfScope".to_string()),
                    params: None,
                    open_ports: Vec::new(),
                    nuclei_findings: Vec::new(),
                    sqlmap_result: None,
                    raw_output: None,
                    error: Some("scope.outOfScope".to_string()),
                };
                audit(
                    user_data_dir,
                    AuditEvent::ToolBlockedOutOfScope,
                    &serde_json::json!({ "tool": format!("run_{}", step.tool.as_str()), "target": step.target }),
                );
                executor_results.push(denied);
                events.on_stage(
                    PipelineStage::Executor,
                    &format!("{}: ditolak (di luar scope program)", step.title),
                );
                continue;
            }
            let result = run_executor_step(step, executor.as_mut());
            audit_executor_result(user_data_dir, step, &result);
            executor_results.push(result.clone());
            events.on_stage(
                PipelineStage::Executor,
                &format!("{}: {}", step.title, result.status.as_str()),
            );
        }
        events.on_agent_status("executor", "done");

        let tool_inputs: Vec<ToolResultInput> = executor_results
            .iter()
            .map(|r| {
                let step = tool_steps
                    .iter()
                    .find(|s| s.id == r.step_id)
                    .expect("step hasil ada di rencana");
                ToolResultInput {
                    step_id: r.step_id.clone(),
                    tool: format!("run_{}", step.tool.as_str()),
                    target: step.target.clone(),
                    status: r.status.as_str().to_string(),
                    open_ports: r.open_ports.clone(),
                    nuclei_findings: if r.nuclei_findings.is_empty() {
                        None
                    } else {
                        Some(r.nuclei_findings.clone())
                    },
                    sqlmap_result: r.sqlmap_result.clone(),
                    raw_output: r.raw_output.clone(),
                }
            })
            .collect();

        events.on_agent_status("analyst", "working");
        events.on_stage(PipelineStage::Analyst, "Memverifikasi temuan…");
        let analysis = run_analyst_task(&tool_inputs, analyst_llm.as_ref());
        audit(
            user_data_dir,
            AuditEvent::AnalystCompleted,
            &serde_json::json!({
                "target": target,
                "findings": analysis.findings.len(),
                "source": analysis.source,
            }),
        );
        events.on_agent_status("analyst", "done");

        events.on_agent_status("reporter", "working");
        events.on_stage(PipelineStage::Reporter, "Menyusun draf laporan…");
        let report = run_reporter_task(&analysis.findings, target, reporter_llm.as_ref());
        audit(
            user_data_dir,
            AuditEvent::ReporterCompleted,
            &serde_json::json!({ "target": target, "source": report.source }),
        );
        events.on_agent_status("reporter", "done");
        events.on_stage(
            PipelineStage::Done,
            &format!("{} temuan terverifikasi", analysis.findings.len()),
        );

        // Rekam ke riwayat (best-effort): kegagalan pencatatan tidak
        // boleh menggagalkan scan yang sudah selesai.
        let schedule_id = match &approval {
            ApprovalMode::Preapproved { schedule_id, .. } => Some(schedule_id.clone()),
            ApprovalMode::Interactive => None,
        };
        let mut program: Option<String> = None;
        for step in &tool_steps {
            let scope_tool = scope_tool_of_step(step).expect("tool step bukan manual");
            let (_, kind, handle) = scope_gate(programs, &step.target, scope_tool);
            if kind == "program" {
                program = handle;
                break;
            }
        }
        let record = ScanRecord {
            id: uuid::Uuid::new_v4().to_string(),
            created_at: chrono::Utc::now().timestamp_millis(),
            target: target.to_string(),
            program,
            schedule_id,
            source: report.source,
            steps: executor_results
                .iter()
                .map(|r| {
                    let step = tool_steps
                        .iter()
                        .find(|s| s.id == r.step_id)
                        .expect("step hasil ada di rencana");
                    ScanStepSummary {
                        step_id: r.step_id.clone(),
                        tool: step.tool.as_str().to_string(),
                        target: step.target.clone(),
                        status: match r.status {
                            ExecutorStatus::Done => "ok".to_string(),
                            ExecutorStatus::Denied => "denied".to_string(),
                            _ => "error".to_string(),
                        },
                    }
                })
                .collect(),
            findings: analysis
                .findings
                .iter()
                .map(|f| SlimFinding {
                    title: f.title.clone(),
                    severity: f.severity,
                    confidence: f.confidence,
                })
                .collect(),
            discarded: analysis.discarded.clone(),
            report_markdown: report.markdown.clone(),
        };
        match recorder.record(&record) {
            Ok(()) => {
                audit(
                    user_data_dir,
                    AuditEvent::ScanRecorded,
                    &serde_json::json!({
                        "scanId": record.id,
                        "target": target,
                        "findings": record.findings.len(),
                    }),
                );
            }
            Err(err) => {
                audit(
                    user_data_dir,
                    AuditEvent::ScanRecordFailed,
                    &serde_json::json!({ "target": target, "error": err }),
                );
            }
        }

        Ok(FullScanResult {
            ok: true,
            target: target.to_string(),
            executor_results,
            analysis,
            report,
        })
    }

    /// Satu langkah tool — port handler `bounty:request-tool-run` di
    /// main.ts. Validasi tool → validasi target per tool → gerbang scope
    /// (sebelum persetujuan) → single-flight approval → Executor.
    pub fn request_tool_run(
        &self,
        tool: &str,
        step_id: &str,
        target: &str,
        deps: ToolRunDeps,
    ) -> Result<ExecutorResult, ToolError> {
        if deps.mcp_url.is_none_or(|u| u.is_empty()) {
            return Err(ToolError::new("mcp.notRunning"));
        }
        let tool_short = match tool {
            "run_nmap" => ToolName::Nmap,
            "run_nuclei" => ToolName::Nuclei,
            "run_sqlmap" => ToolName::Sqlmap,
            _ => {
                return Err(ToolError::with("toolrun.unknownTool", "tool", tool));
            }
        };
        if step_id.is_empty() || target.is_empty() {
            return Err(ToolError::new("toolrun.invalidStep"));
        }
        // Validasi target per tool (nuclei/sqlmap: URL; nmap: host).
        let validation: Result<(), ToolError> = match tool_short {
            ToolName::Nuclei => validate_nuclei_args(&serde_json::json!({ "targetUrl": target }))
                .map(|_| ()),
            ToolName::Sqlmap => validate_sqlmap_args(&serde_json::json!({ "targetUrl": target }))
                .map(|_| ()),
            ToolName::Nmap => {
                if is_allowed_target(target) {
                    Ok(())
                } else {
                    Err(ToolError::new("toolrun.targetInvalid"))
                }
            }
            ToolName::Manual => unreachable!("manual tidak sampai ke sini"),
        };
        if let Err(e) = validation {
            // Kode validator (nuclei.*/sqlmap.*) diteruskan apa adanya —
            // sama seperti TS yang melempar CodedError-nya kembali.
            // Hanya bila bukan kode validator, pakai toolrun.targetInvalid.
            if e.code.starts_with("nuclei.") || e.code.starts_with("sqlmap.") {
                return Err(e);
            }
            return Err(ToolError::new("toolrun.targetInvalid"));
        }
        // Gerbang scope — sebelum persetujuan diminta.
        let scope_tool = match tool_short {
            ToolName::Nmap => ScopeTool::Nmap,
            ToolName::Nuclei => ScopeTool::Nuclei,
            ToolName::Sqlmap => ScopeTool::Sqlmap,
            ToolName::Manual => unreachable!(),
        };
        let (allowed, _, _) = scope_gate(deps.programs, target, scope_tool);
        if !allowed {
            audit(
                deps.user_data_dir,
                AuditEvent::ToolBlockedOutOfScope,
                &serde_json::json!({ "tool": tool, "target": target }),
            );
            return Err(ToolError::with("scope.outOfScope", "host", host_of_target(target))
                .with_param("tool", scope_tool.as_str()));
        }
        // Single-flight approval: satu dialog dalam satu waktu.
        if self
            .approval_pending
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(ToolError::new("approval.pendingExists"));
        }
        let title = match tool_short {
            ToolName::Nmap => format!("Port scan {target}"),
            ToolName::Nuclei => format!("Template scan {target} (Nuclei)"),
            ToolName::Sqlmap => format!("Uji injeksi SQL pada {target}"),
            ToolName::Manual => unreachable!(),
        };
        let step = PlanStep {
            id: step_id.to_string(),
            title,
            tool: tool_short,
            target: target.to_string(),
            requires_approval: true,
            templates: None,
        };
        let ToolRunDeps {
            mut executor,
            mut events,
            user_data_dir,
            ..
        } = deps;
        events.on_agent_status("executor", "working");
        let result = run_executor_step(&step, executor.as_mut());
        audit_executor_result(user_data_dir, &step, &result);
        events.on_agent_status(
            "executor",
            if result.status == ExecutorStatus::Done {
                "done"
            } else {
                "idle"
            },
        );
        self.approval_pending.store(false, Ordering::SeqCst);
        Ok(result)
    }
}

impl Default for PipelineRunner {
    fn default() -> Self {
        Self::new()
    }
}

/// Validasi rencana yang dikirim renderer — port `validatePlanPayload`
/// di main.ts.
///
/// Penyimpangan yang didokumentasikan: di TS, `plan.hostNotAllowed`
/// yang dilempar di dalam `try` langsung ditangkap `catch` yang sama
/// dan diubah jadi `plan.invalidTargetUrl` — jadi host nuclei/sqlmap
/// yang tidak diizinkan OBSERVABLE-nya adalah `plan.invalidTargetUrl`.
/// Perilaku itu dipertahankan di sini (bukan kode hostNotAllowed).
/// Judul fallback memakai teks Indonesia dari katalog
/// (`main.planStepFallback` = "Langkah {id}").
pub fn validate_plan_payload(
    payload: &serde_json::Value,
) -> Result<(String, Vec<PlanStep>), ToolError> {
    let obj = match payload.as_object() {
        Some(o) => o,
        None => return Err(ToolError::new("plan.invalid")),
    };
    let target_raw = obj.get("target").and_then(|v| v.as_str()).unwrap_or("");
    if target_raw.is_empty() || !is_allowed_target(target_raw) {
        return Err(ToolError::new("plan.invalidTarget"));
    }
    let steps_raw = match obj.get("steps").and_then(|v| v.as_array()) {
        Some(s) if !s.is_empty() && s.len() <= 10 => s,
        _ => return Err(ToolError::new("plan.invalidSteps")),
    };
    let mut steps: Vec<PlanStep> = Vec::new();
    for raw in steps_raw {
        let s = raw.as_object().cloned().unwrap_or_default();
        let id = match s.get("id").and_then(|v| v.as_str()) {
            Some(id) if !id.is_empty() => id.to_string(),
            _ => return Err(ToolError::new("plan.invalidStep")),
        };
        let target_s = match s.get("target").and_then(|v| v.as_str()) {
            Some(t) if !t.is_empty() => t.to_string(),
            _ => return Err(ToolError::new("plan.invalidStep")),
        };
        let tool = match s.get("tool").and_then(|v| v.as_str()) {
            Some("nmap") => ToolName::Nmap,
            Some("nuclei") => ToolName::Nuclei,
            Some("sqlmap") => ToolName::Sqlmap,
            Some("manual") => ToolName::Manual,
            other => {
                return Err(ToolError::with(
                    "plan.unknownTool",
                    "tool",
                    other.unwrap_or(""),
                ))
            }
        };
        let mut step_target = target_s;
        match tool {
            ToolName::Nuclei | ToolName::Sqlmap => {
                // URL harus bisa di-parse DAN host-nya diizinkan — keduanya
                // observable sebagai plan.invalidTargetUrl (quirk TS).
                let parsed = url::Url::parse(&step_target);
                let host_ok = parsed
                    .as_ref()
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_string()))
                    .map(|h| is_allowed_target(&h))
                    .unwrap_or(false);
                if parsed.is_err() || !host_ok {
                    return Err(ToolError::new("plan.invalidTargetUrl"));
                }
            }
            _ => {
                if !is_allowed_target(&step_target) {
                    return Err(ToolError::new("plan.invalidStep"));
                }
                step_target = step_target.to_lowercase();
            }
        }
        let title = s
            .get("title")
            .and_then(|v| v.as_str())
            .map(|t| t.to_string())
            .unwrap_or_else(|| format!("Langkah {id}"));
        let templates = if tool == ToolName::Nuclei {
            match s.get("templates").and_then(|v| v.as_str()) {
                Some(t) if !t.trim().is_empty() && t.len() <= 500 && !t.contains("..") => {
                    Some(t.trim().to_string())
                }
                _ => None,
            }
        } else {
            None
        };
        steps.push(PlanStep {
            id,
            title,
            tool,
            target: step_target,
            requires_approval: true,
            templates,
        });
    }
    Ok((target_raw.to_lowercase(), steps))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::executor::{ApprovalOutcome, ExecutorDeps, ToolArgs, ToolCallResult};
    use crate::agents::Severity;
    use crate::llm::LlmError;
    use crate::scope::ProgramScope;
    use serde_json::json;
    use std::sync::{Arc, Mutex as StdMutex};

    // ---------- Stub generik ----------

    pub struct RecordingEvents {
        pub stages: Vec<(String, String)>,
        pub statuses: Vec<(String, String)>,
    }

    impl RecordingEvents {
        fn new() -> Self {
            RecordingEvents {
                stages: Vec::new(),
                statuses: Vec::new(),
            }
        }
    }

    impl PipelineEvents for RecordingEvents {
        fn on_stage(&mut self, stage: PipelineStage, detail: &str) {
            self.stages
                .push((stage.as_str().to_string(), detail.to_string()));
        }

        fn on_agent_status(&mut self, agent: &str, status: &str) {
            self.statuses.push((agent.to_string(), status.to_string()));
        }
    }

    pub struct StubRecorder {
        pub records: Vec<ScanRecord>,
        pub fail: bool,
    }

    impl ScanRecorder for StubRecorder {
        fn record(&mut self, record: &ScanRecord) -> Result<(), String> {
            if self.fail {
                return Err("disk penuh (stub)".to_string());
            }
            self.records.push(record.clone());
            Ok(())
        }
    }

    /// Recorder yang catatannya bisa dibaca kembali setelah pipeline
    /// selesai (Box<dyn ScanRecorder> sudah di-move).
    pub struct SharedRecorder {
        pub records: Arc<StdMutex<Vec<ScanRecord>>>,
        pub fail: bool,
    }

    #[test]
    fn is_running_false_when_idle() {
        // T7: accessor guard single-flight untuk ticker jadwal.
        assert!(!PipelineRunner::new().is_running());
        assert!(!PipelineRunner::default().is_running());
    }

    impl ScanRecorder for SharedRecorder {
        fn record(&mut self, record: &ScanRecord) -> Result<(), String> {
            if self.fail {
                return Err("disk penuh (stub)".to_string());
            }
            self.records.lock().unwrap().push(record.clone());
            Ok(())
        }
    }

    /// Executor stub: approval selalu disetujui (token dummy), call_tool
    /// mengembalikan hasil kalengan per tool + mencatat pemanggilan.
    pub struct StubExecutor {
        pub approvals_requested: Vec<String>,
        pub calls: Vec<(String, serde_json::Value)>,
        pub deny: bool,
    }

    impl StubExecutor {
        fn new() -> Self {
            StubExecutor {
                approvals_requested: Vec::new(),
                calls: Vec::new(),
                deny: false,
            }
        }
    }

    impl ExecutorDeps for StubExecutor {
        fn request_approval(
            &mut self,
            step: &PlanStep,
            _args: &ToolArgs,
        ) -> ApprovalOutcome {
            self.approvals_requested.push(step.id.clone());
            if self.deny {
                ApprovalOutcome::denied()
            } else {
                ApprovalOutcome::approved("token-stub")
            }
        }

        fn call_tool(
            &mut self,
            tool: &str,
            args: serde_json::Value,
            approval_token: &str,
        ) -> Result<ToolCallResult, ToolError> {
            assert_eq!(approval_token, "token-stub");
            self.calls.push((tool.to_string(), args.clone()));
            let mut result = ToolCallResult {
                ok: true,
                ..Default::default()
            };
            match tool {
                "run_nmap" => {
                    result.open_ports = vec![crate::agents::OpenPort {
                        port: 22,
                        protocol: crate::agents::Protocol::Tcp,
                        state: "open".to_string(),
                        service: "ssh".to_string(),
                    }];
                    result.raw_output = Some("22/tcp open ssh".to_string());
                }
                "run_nuclei" => {
                    result.nuclei_findings = vec![crate::agents::NucleiFinding {
                        template_id: "http-technologies".to_string(),
                        name: "Tech Detect".to_string(),
                        severity: "info".to_string(),
                        matched_at: "http://localhost".to_string(),
                        host: "localhost".to_string(),
                        description: None,
                    }];
                }
                "run_sqlmap" => {
                    result.sqlmap_result = Some(crate::agents::SqlmapResult {
                        vulnerable: false,
                        findings: vec![],
                    });
                }
                _ => {}
            }
            Ok(result)
        }
    }

    fn plan_steps() -> Vec<PlanStep> {
        vec![
            PlanStep {
                id: "s1".into(),
                title: "Port scan localhost".into(),
                tool: ToolName::Nmap,
                target: "localhost".into(),
                requires_approval: true,
                templates: None,
            },
            PlanStep {
                id: "s2".into(),
                title: "Template scan localhost (Nuclei)".into(),
                tool: ToolName::Nuclei,
                target: "http://localhost".into(),
                requires_approval: true,
                templates: Some("http/technologies".into()),
            },
            PlanStep {
                id: "s3".into(),
                title: "Verifikasi + draf".into(),
                tool: ToolName::Manual,
                target: "localhost".into(),
                requires_approval: false,
                templates: None,
            },
        ]
    }

    fn stub_llm_analyst() -> impl LlmGenerate {
        |_prompt: &str| -> Result<String, LlmError> {
            Ok(r#"{"findings": [{"title": "SSH terbuka ke jaringan", "severity": "medium", "confidence": "high", "evidence": "nmap: 22/tcp open", "reproduction": "nmap -p 22 localhost", "recommendation": "Batasi SSH."}], "discarded": []}"#.to_string())
        }
    }

    fn stub_llm_reporter() -> impl LlmGenerate {
        |_prompt: &str| -> Result<String, LlmError> {
            Ok("# Laporan Bug Bounty — localhost\n\n## Summary\n\nSatu temuan terverifikasi pada localhost. Laporan ini cukup panjang untuk lolos batas 50 karakter.".to_string())
        }
    }

    fn temp_user_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-t6-pipeline-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn audit_events(dir: &Path) -> Vec<String> {
        let log = dir.join("logs").join("audit.log");
        let Ok(text) = std::fs::read_to_string(log) else {
            return vec![];
        };
        text.lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .filter_map(|v| v.get("event").and_then(|e| e.as_str()).map(|s| s.to_string()))
            .collect()
    }

    // ---------- Pipeline: happy path ----------

    #[test]
    fn pipeline_full_run_executor_analyst_reporter_in_order() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let events = Box::new(RecordingEvents::new());
        let recorder = Box::new(StubRecorder {
            records: vec![],
            fail: false,
        });
        let result = runner
            .run_scan_pipeline(
                "localhost",
                &plan_steps(),
                PipelineDeps {
                    executor: Box::new(StubExecutor::new()),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events,
                    recorder,
                    programs: &[],
                    user_data_dir: &dir,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Interactive,
                },
            )
            .unwrap();
        assert!(result.ok);
        assert_eq!(result.target, "localhost");
        // Langkah manual (s3) disaring — hanya 2 hasil executor.
        assert_eq!(result.executor_results.len(), 2);
        assert!(result
            .executor_results
            .iter()
            .all(|r| r.status == ExecutorStatus::Done));
        assert_eq!(result.analysis.findings.len(), 1);
        assert_eq!(result.analysis.findings[0].severity, Severity::Medium);
        assert_eq!(result.analysis.source, crate::agents::PlanSource::Llm);
        assert!(result.report.markdown.contains("Laporan Bug Bounty"));
        // Audit: tool.called x2, analyst + reporter completed, recorded.
        let events_log = audit_events(&dir);
        assert_eq!(
            events_log
                .iter()
                .filter(|e| *e == "tool.called")
                .count(),
            2
        );
        assert!(events_log.contains(&"analyst.completed".to_string()));
        assert!(events_log.contains(&"reporter.completed".to_string()));
        assert!(events_log.contains(&"scan.recorded".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_events_in_order_executor_analyst_reporter_done() {
        // Events dibagikan lewat Arc supaya bisa dibaca kembali setelah
        // pipeline selesai (Box<dyn PipelineEvents> sudah di-move).
        struct SharedEvents {
            stages: Arc<StdMutex<Vec<String>>>,
            statuses: Arc<StdMutex<Vec<(String, String)>>>,
        }
        impl PipelineEvents for SharedEvents {
            fn on_stage(&mut self, stage: PipelineStage, _detail: &str) {
                self.stages.lock().unwrap().push(stage.as_str().to_string());
            }
            fn on_agent_status(&mut self, agent: &str, status: &str) {
                self.statuses
                    .lock()
                    .unwrap()
                    .push((agent.to_string(), status.to_string()));
            }
        }
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let stages = Arc::new(StdMutex::new(Vec::<String>::new()));
        let statuses = Arc::new(StdMutex::new(Vec::<(String, String)>::new()));
        let events = Box::new(SharedEvents {
            stages: Arc::clone(&stages),
            statuses: Arc::clone(&statuses),
        });
        let result = runner.run_scan_pipeline(
            "localhost",
            &plan_steps(),
            PipelineDeps {
                executor: Box::new(StubExecutor::new()),
                analyst_llm: Box::new(stub_llm_analyst()),
                reporter_llm: Box::new(stub_llm_reporter()),
                events,
                recorder: Box::new(StubRecorder {
                    records: vec![],
                    fail: false,
                }),
                programs: &[],
                user_data_dir: &dir,
                mcp_url: Some("http://127.0.0.1:9/mcp"),
                approval: ApprovalMode::Interactive,
            },
        );
        assert!(result.is_ok());
        // executor (mulai) + 2 per-step + analyst + reporter + done.
        assert_eq!(
            *stages.lock().unwrap(),
            vec!["executor", "executor", "executor", "analyst", "reporter", "done"]
        );
        assert_eq!(
            *statuses.lock().unwrap(),
            vec![
                ("executor".to_string(), "working".to_string()),
                ("executor".to_string(), "done".to_string()),
                ("analyst".to_string(), "working".to_string()),
                ("analyst".to_string(), "done".to_string()),
                ("reporter".to_string(), "working".to_string()),
                ("reporter".to_string(), "done".to_string()),
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_scope_denied_step_skips_tool_and_continues() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let programs = vec![ProgramScope {
            handle: "acme".into(),
            domains: vec!["example.com".into()],
            tools: vec![ScopeTool::Nmap],
            notes: None,
        }];
        let steps = vec![
            PlanStep {
                id: "s1".into(),
                title: "Port scan evil.com".into(),
                tool: ToolName::Nmap,
                target: "evil.com".into(),
                requires_approval: true,
                templates: None,
            },
            PlanStep {
                id: "s2".into(),
                title: "Port scan localhost".into(),
                tool: ToolName::Nmap,
                target: "localhost".into(),
                requires_approval: true,
                templates: None,
            },
        ];
        let executor = StubExecutor::new();
        let result = runner
            .run_scan_pipeline(
                "evil.com",
                &steps,
                PipelineDeps {
                    executor: Box::new(executor),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(StubRecorder {
                        records: vec![],
                        fail: false,
                    }),
                    programs: &programs,
                    user_data_dir: &dir,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Interactive,
                },
            )
            .unwrap();
        // s1 denied (scope), s2 done — pipeline tetap jalan sampai reporter.
        assert_eq!(result.executor_results[0].status, ExecutorStatus::Denied);
        assert_eq!(result.executor_results[0].code.as_deref(), Some("scope.outOfScope"));
        assert_eq!(result.executor_results[1].status, ExecutorStatus::Done);
        let log = audit_events(&dir);
        assert!(log.contains(&"tool.blocked_out_of_scope".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_single_flight_guard() {
        use std::sync::mpsc;
        // Executor yang memblokir di call_tool sampai channel ditutup.
        struct BlockingExecutor {
            tx_started: mpsc::Sender<()>,
            rx_release: mpsc::Receiver<()>,
        }
        impl ExecutorDeps for BlockingExecutor {
            fn request_approval(
                &mut self,
                _step: &PlanStep,
                _args: &ToolArgs,
            ) -> ApprovalOutcome {
                ApprovalOutcome::approved("t")
            }
            fn call_tool(
                &mut self,
                _tool: &str,
                _args: serde_json::Value,
                _token: &str,
            ) -> Result<ToolCallResult, ToolError> {
                let _ = self.tx_started.send(());
                let _ = self.rx_release.recv();
                Ok(ToolCallResult {
                    ok: true,
                    ..Default::default()
                })
            }
        }
        let dir = temp_user_dir();
        let runner = Arc::new(PipelineRunner::new());
        let (tx_started, rx_started) = mpsc::channel::<()>();
        let (tx_release, rx_release) = mpsc::channel::<()>();
        let steps = vec![PlanStep {
            id: "s1".into(),
            title: "Port scan localhost".into(),
            tool: ToolName::Nmap,
            target: "localhost".into(),
            requires_approval: true,
            templates: None,
        }];
        let runner2 = Arc::clone(&runner);
        let dir2 = dir.clone();
        let steps2 = steps.clone();
        let handle = std::thread::spawn(move || {
            let _ = runner2.run_scan_pipeline(
                "localhost",
                &steps2,
                PipelineDeps {
                    executor: Box::new(BlockingExecutor {
                        tx_started,
                        rx_release,
                    }),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(StubRecorder {
                        records: vec![],
                        fail: false,
                    }),
                    programs: &[],
                    user_data_dir: &dir2,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Interactive,
                },
            );
        });
        // Tunggu pipeline pertama benar-benar jalan (blokir di tool).
        rx_started.recv().unwrap();
        let err = runner
            .run_scan_pipeline(
                "localhost",
                &steps,
                PipelineDeps {
                    executor: Box::new(StubExecutor::new()),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(StubRecorder {
                        records: vec![],
                        fail: false,
                    }),
                    programs: &[],
                    user_data_dir: &dir,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Interactive,
                },
            )
            .unwrap_err();
        assert_eq!(err.code, "scan.alreadyRunning");
        let _ = tx_release.send(());
        let _ = handle.join();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_requires_mcp_url() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let err = runner
            .run_scan_pipeline(
                "localhost",
                &plan_steps(),
                PipelineDeps {
                    executor: Box::new(StubExecutor::new()),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(StubRecorder {
                        records: vec![],
                        fail: false,
                    }),
                    programs: &[],
                    user_data_dir: &dir,
                    mcp_url: None,
                    approval: ApprovalMode::Interactive,
                },
            )
            .unwrap_err();
        assert_eq!(err.code, "mcp.notRunning");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_recorder_failure_still_succeeds() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let result = runner
            .run_scan_pipeline(
                "localhost",
                &plan_steps(),
                PipelineDeps {
                    executor: Box::new(StubExecutor::new()),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(StubRecorder {
                        records: vec![],
                        fail: true,
                    }),
                    programs: &[],
                    user_data_dir: &dir,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Interactive,
                },
            )
            .unwrap();
        assert!(result.ok);
        let log = audit_events(&dir);
        assert!(log.contains(&"scan.record_failed".to_string()));
        assert!(!log.contains(&"scan.recorded".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipeline_preapproved_records_schedule_id_and_program() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let programs = vec![ProgramScope {
            handle: "acme".into(),
            domains: vec!["example.com".into()],
            tools: vec![ScopeTool::Nmap, ScopeTool::Nuclei],
            notes: None,
        }];
        let steps = vec![PlanStep {
            id: "s1".into(),
            title: "Port scan example.com".into(),
            tool: ToolName::Nmap,
            target: "example.com".into(),
            requires_approval: true,
            templates: None,
        }];
        let recorder = SharedRecorder {
            records: Arc::new(StdMutex::new(Vec::new())),
            fail: false,
        };
        let records_handle = Arc::clone(&recorder.records);
        let result = runner
            .run_scan_pipeline(
                "example.com",
                &steps,
                PipelineDeps {
                    executor: Box::new(StubExecutor::new()),
                    analyst_llm: Box::new(stub_llm_analyst()),
                    reporter_llm: Box::new(stub_llm_reporter()),
                    events: Box::new(RecordingEvents::new()),
                    recorder: Box::new(recorder),
                    programs: &programs,
                    user_data_dir: &dir,
                    mcp_url: Some("http://127.0.0.1:9/mcp"),
                    approval: ApprovalMode::Preapproved {
                        schedule_id: "sched-1".into(),
                        schedule_name: Some("Mingguan".into()),
                    },
                },
            )
            .unwrap();
        assert!(result.ok);
        let records = records_handle.lock().unwrap();
        assert_eq!(records.len(), 1);
        let rec = &records[0];
        assert_eq!(rec.schedule_id.as_deref(), Some("sched-1"));
        assert_eq!(rec.program.as_deref(), Some("acme"));
        assert_eq!(rec.steps[0].status, "ok");
        assert_eq!(rec.findings.len(), 1);
        assert_eq!(rec.findings[0].title, "SSH terbuka ke jaringan");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preapproved_requester_issues_token_and_audits() {
        let dir = temp_user_dir();
        let store = Arc::new(StdMutex::new(ApprovalStore::new()));
        let mut requester = PreapprovedRequester::new(&store, "sched-9", &dir);
        let step = PlanStep {
            id: "s1".into(),
            title: "Port scan localhost".into(),
            tool: ToolName::Nmap,
            target: "localhost".into(),
            requires_approval: true,
            templates: None,
        };
        let args = ToolArgs::Nmap(crate::tools::nmap::NmapArgs {
            target: "localhost".into(),
            ports: "1-1024".into(),
            service_scan: true,
        });
        let outcome = requester.request_approval(&step, &args);
        assert!(outcome.approved);
        let token = outcome.approval_token.unwrap();
        // Token sekali pakai + terikat — verifikasi langsung di store.
        assert!(store.lock().unwrap().verify(
            &token,
            "run_nmap",
            "localhost",
            &args.to_json()
        ));
        assert!(!store.lock().unwrap().verify(
            &token,
            "run_nmap",
            "localhost",
            &args.to_json()
        ));
        let log = audit_events(&dir);
        assert!(log.contains(&"approval.granted".to_string()));
        // Token TIDAK PERNAH muncul di audit log.
        let raw = std::fs::read_to_string(dir.join("logs").join("audit.log")).unwrap();
        assert!(!raw.contains(&token));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---------- request_tool_run ----------

    fn tool_run_deps(
        dir: &Path,
    ) -> (ToolRunDeps<'_>, Arc<StdMutex<Vec<(String, serde_json::Value)>>>) {
        let calls = Arc::new(StdMutex::new(Vec::new()));
        let calls2 = Arc::clone(&calls);
        struct SpyExecutor {
            calls: Arc<StdMutex<Vec<(String, serde_json::Value)>>>,
        }
        impl ExecutorDeps for SpyExecutor {
            fn request_approval(
                &mut self,
                _step: &PlanStep,
                _args: &ToolArgs,
            ) -> ApprovalOutcome {
                ApprovalOutcome::approved("t")
            }
            fn call_tool(
                &mut self,
                tool: &str,
                args: serde_json::Value,
                _token: &str,
            ) -> Result<ToolCallResult, ToolError> {
                self.calls.lock().unwrap().push((tool.to_string(), args));
                Ok(ToolCallResult {
                    ok: true,
                    ..Default::default()
                })
            }
        }
        let deps = ToolRunDeps {
            executor: Box::new(SpyExecutor { calls: calls2 }),
            events: Box::new(RecordingEvents::new()),
            programs: &[],
            user_data_dir: dir,
            mcp_url: Some("http://127.0.0.1:9/mcp"),
        };
        (deps, calls)
    }

    #[test]
    fn request_tool_run_success_and_audits() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let (deps, calls) = tool_run_deps(&dir);
        let result = runner
            .request_tool_run("run_nmap", "s1", "localhost", deps)
            .unwrap();
        assert_eq!(result.status, ExecutorStatus::Done);
        assert_eq!(calls.lock().unwrap().len(), 1);
        assert!(audit_events(&dir).contains(&"tool.called".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn request_tool_run_rejects_unknown_tool_and_bad_target() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let (deps, _) = tool_run_deps(&dir);
        let err = runner
            .request_tool_run("run_zap", "s1", "localhost", deps)
            .unwrap_err();
        assert_eq!(err.code, "toolrun.unknownTool");
        // Target nuclei bukan URL.
        let (deps, _) = tool_run_deps(&dir);
        let err = runner
            .request_tool_run("run_nuclei", "s1", "localhost", deps)
            .unwrap_err();
        assert!(err.code.starts_with("nuclei."));
        // Target nmap tidak diizinkan.
        let (deps, _) = tool_run_deps(&dir);
        let err = runner
            .request_tool_run("run_nmap", "s1", "exa mple.com", deps)
            .unwrap_err();
        assert_eq!(err.code, "toolrun.targetInvalid");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn request_tool_run_scope_denied_before_approval() {
        let dir = temp_user_dir();
        let runner = PipelineRunner::new();
        let programs = vec![ProgramScope {
            handle: "acme".into(),
            domains: vec!["example.com".into()],
            tools: vec![ScopeTool::Nmap],
            notes: None,
        }];
        // Executor yang mencatat bila request_approval dipanggil.
        let asked = Arc::new(StdMutex::new(false));
        let asked2 = Arc::clone(&asked);
        struct GuardExecutor {
            asked: Arc<StdMutex<bool>>,
        }
        impl ExecutorDeps for GuardExecutor {
            fn request_approval(
                &mut self,
                _step: &PlanStep,
                _args: &ToolArgs,
            ) -> ApprovalOutcome {
                *self.asked.lock().unwrap() = true;
                ApprovalOutcome::approved("t")
            }
            fn call_tool(
                &mut self,
                _tool: &str,
                _args: serde_json::Value,
                _token: &str,
            ) -> Result<ToolCallResult, ToolError> {
                Ok(ToolCallResult {
                    ok: true,
                    ..Default::default()
                })
            }
        }
        let deps = ToolRunDeps {
            executor: Box::new(GuardExecutor { asked: asked2 }),
            events: Box::new(RecordingEvents::new()),
            programs: &programs,
            user_data_dir: &dir,
            mcp_url: Some("http://127.0.0.1:9/mcp"),
        };
        let err = runner
            .request_tool_run("run_nmap", "s1", "evil.com", deps)
            .unwrap_err();
        assert_eq!(err.code, "scope.outOfScope");
        // Persetujuan TIDAK PERNAH diminta.
        assert!(!*asked.lock().unwrap());
        assert!(audit_events(&dir).contains(&"tool.blocked_out_of_scope".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn request_tool_run_pending_approval_blocks_second() {
        use std::sync::mpsc;
        let dir = temp_user_dir();
        let runner = Arc::new(PipelineRunner::new());
        // Executor yang memblokir di request_approval sampai dilepas.
        struct BlockingApproval {
            tx_started: mpsc::Sender<()>,
            rx_release: mpsc::Receiver<()>,
        }
        impl ExecutorDeps for BlockingApproval {
            fn request_approval(
                &mut self,
                _step: &PlanStep,
                _args: &ToolArgs,
            ) -> ApprovalOutcome {
                let _ = self.tx_started.send(());
                let _ = self.rx_release.recv();
                ApprovalOutcome::approved("t")
            }
            fn call_tool(
                &mut self,
                _tool: &str,
                _args: serde_json::Value,
                _token: &str,
            ) -> Result<ToolCallResult, ToolError> {
                Ok(ToolCallResult {
                    ok: true,
                    ..Default::default()
                })
            }
        }
        let (tx_started, rx_started) = mpsc::channel::<()>();
        let (tx_release, rx_release) = mpsc::channel::<()>();
        let runner2 = Arc::clone(&runner);
        let dir2 = dir.clone();
        let handle = std::thread::spawn(move || {
            let deps = ToolRunDeps {
                executor: Box::new(BlockingApproval {
                    tx_started,
                    rx_release,
                }),
                events: Box::new(RecordingEvents::new()),
                programs: &[],
                user_data_dir: &dir2,
                mcp_url: Some("http://127.0.0.1:9/mcp"),
            };
            let _ = runner2.request_tool_run("run_nmap", "s1", "localhost", deps);
        });
        rx_started.recv().unwrap();
        // Panggilan kedua saat dialog pertama masih terbuka → ditolak.
        let (deps, _) = tool_run_deps(&dir);
        let err = runner
            .request_tool_run("run_nmap", "s2", "localhost", deps)
            .unwrap_err();
        assert_eq!(err.code, "approval.pendingExists");
        let _ = tx_release.send(());
        let _ = handle.join();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---------- validate_plan_payload ----------

    #[test]
    fn validate_plan_payload_ok_and_normalized() {
        let (target, steps) = validate_plan_payload(&json!({
            "target": "Example.COM",
            "steps": [
                {"id": "s1", "title": "Scan", "tool": "nmap", "target": "EXAMPLE.com", "requiresApproval": false},
                {"id": "s2", "tool": "nuclei", "target": "http://example.com", "templates": "http/technologies"},
            ]
        }))
        .unwrap();
        assert_eq!(target, "example.com");
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0].target, "example.com");
        assert!(steps[0].requires_approval); // dipaksa true
        assert_eq!(steps[1].title, "Langkah s2"); // fallback judul
        assert_eq!(steps[1].templates.as_deref(), Some("http/technologies"));
    }

    #[test]
    fn validate_plan_payload_rejects_bad_inputs() {
        assert_eq!(
            validate_plan_payload(&json!([])).unwrap_err().code,
            "plan.invalid"
        );
        assert_eq!(
            validate_plan_payload(&json!({"target": "exa mple.com", "steps": [{"id": "s1", "tool": "nmap", "target": "localhost"}]})).unwrap_err().code,
            "plan.invalidTarget"
        );
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": []})).unwrap_err().code,
            "plan.invalidSteps"
        );
        let many: Vec<serde_json::Value> = (0..11)
            .map(|i| json!({"id": format!("s{i}"), "tool": "nmap", "target": "localhost"}))
            .collect();
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": many})).unwrap_err().code,
            "plan.invalidSteps"
        );
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": [{"id": "s1", "tool": "zap", "target": "localhost"}]})).unwrap_err().code,
            "plan.unknownTool"
        );
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": [{"tool": "nmap", "target": "localhost"}]})).unwrap_err().code,
            "plan.invalidStep"
        );
        // Nuclei: URL tidak bisa di-parse → invalidTargetUrl.
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": [{"id": "s1", "tool": "nuclei", "target": "bukan-url"}]})).unwrap_err().code,
            "plan.invalidTargetUrl"
        );
        // Nuclei: host tidak diizinkan → JUGA invalidTargetUrl (quirk TS).
        assert_eq!(
            validate_plan_payload(&json!({"target": "localhost", "steps": [{"id": "s1", "tool": "nuclei", "target": "http://exa mple.com"}]})).unwrap_err().code,
            "plan.invalidTargetUrl"
        );
        // Templates dengan '..' dibuang (bukan error).
        let (_, steps) = validate_plan_payload(&json!({
            "target": "localhost",
            "steps": [{"id": "s1", "tool": "nuclei", "target": "http://localhost", "templates": "../evil"}]
        }))
        .unwrap();
        assert_eq!(steps[0].templates, None);
    }

    // ---------- scope_gate ----------

    #[test]
    fn scope_gate_local_program_denied() {
        let programs = vec![ProgramScope {
            handle: "acme".into(),
            domains: vec!["example.com".into()],
            tools: vec![ScopeTool::Nmap],
            notes: None,
        }];
        assert_eq!(
            scope_gate(&programs, "localhost", ScopeTool::Nmap),
            (true, "local", None)
        );
        assert_eq!(
            scope_gate(&programs, "example.com", ScopeTool::Nmap),
            (true, "program", Some("acme".to_string()))
        );
        assert_eq!(
            scope_gate(&programs, "evil.com", ScopeTool::Nmap),
            (false, "denied", None)
        );
    }

    #[test]
    fn mcp_executor_deps_maps_results_per_tool() {
        // McpExecutorDeps::call_tool memetakan hasil MCP per tool — diuji
        // melawan server MCP sungguhan (runner stub) + ApprovalStore.
        use crate::mcp::approvals::ApprovalStore as Store;
        use crate::mcp::server::{start_mcp_server, McpServerOptions};
        let approvals = Arc::new(StdMutex::new(Store::new()));
        let handle = start_mcp_server(McpServerOptions {
            bearer_token: "bearer-test".to_string(),
            approvals: Arc::clone(&approvals),
            run_tool: Some(Arc::new(|name, _| {
                Ok(match name {
                    "run_nmap" => json!({"tool": "run_nmap", "target": "localhost", "openPorts": [{"port": 22, "protocol": "tcp", "state": "open", "service": "ssh"}], "rawOutput": "22/tcp open ssh", "durationMs": 5}),
                    _ => json!({}),
                })
            })),
        })
        .unwrap();
        // Requester stub yang menerbitkan token dari store yang sama.
        struct StoreRequester {
            store: Arc<StdMutex<Store>>,
        }
        impl ApprovalRequester for StoreRequester {
            fn request_approval(
                &mut self,
                step: &PlanStep,
                args: &ToolArgs,
            ) -> ApprovalOutcome {
                let tool_name = format!("run_{}", step.tool.as_str());
                let target = args_bound_target(args);
                let token = {
                    let mut s = self.store.lock().unwrap();
                    s.issue(&tool_name, &target, &args.to_json())
                };
                ApprovalOutcome::approved(token)
            }
        }
        let mut deps = McpExecutorDeps::new(
            Box::new(StoreRequester {
                store: Arc::clone(&approvals),
            }),
            handle.url(),
            "bearer-test",
        );
        let step = PlanStep {
            id: "s1".into(),
            title: "Port scan localhost".into(),
            tool: ToolName::Nmap,
            target: "localhost".into(),
            requires_approval: true,
            templates: None,
        };
        let result = run_executor_step(&step, &mut deps);
        assert_eq!(result.status, ExecutorStatus::Done);
        assert_eq!(result.open_ports.len(), 1);
        assert_eq!(result.open_ports[0].port, 22);
        assert_eq!(result.raw_output.as_deref(), Some("22/tcp open ssh"));
        handle.stop();
    }
}
