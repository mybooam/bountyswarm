//! Executor — port bagian Executor dari `src/agents/crew.ts`.
//!
//! Satu-satunya agen yang boleh memanggil tool, dan hanya setelah Bos
//! menyetujui. Urutan yang ditegakkan di sini (bukan di UI):
//!   1. minta persetujuan,
//!   2. kalau ditolak -> status 'denied', tool TIDAK dipanggil,
//!   3. kalau disetujui -> panggil tool dengan approvalToken,
//!   4. kembalikan hasil terstruktur ke pemanggil.
//!
//! `request_approval` dan `call_tool` di-inject lewat trait
//! [`ExecutorDeps`] supaya logika ini bisa diuji tanpa MCP/UI/nmap
//! sungguhan. Implementasi MCP sungguhan BUKAN T5 (itu T6).
//!
//! Perbedaan yang disengaja dari TS: `error` di hasil membawa KODE
//! error (mis. `executor.deniedByBoss`), BUKAN pesan yang sudah
//! diterjemahkan — terjemahan ke bahasa aktif dilakukan lapisan
//! command/MCP dari katalog yang sama (konvensi error core T5).
//! Alasannya: core tidak membawa katalog i18n.
//!
//! Satu lagi: di TS, `step.tool` berupa string sehingga tool tak
//! dikenal mungkin lolos (`executor.toolUnavailable`). Di Rust,
//! `ToolName` adalah enum — tool tak dikenal ditolak saat deserialisasi
//! (fail closed), jadi cabang itu tidak diperlukan di sini.

use serde::{Deserialize, Serialize};

use super::{NucleiFinding, OpenPort, PlanStep, SqlmapResult, ToolName};
use crate::tools::nmap::{default_nmap_args, NmapArgs};
use crate::tools::nuclei::{default_nuclei_args, NucleiArgs};
use crate::tools::sqlmap::{default_sqlmap_args, SqlmapArgs};
use crate::tools::ToolError;

/// Status eksekusi satu langkah — sama dengan `ExecutorStatus` di TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExecutorStatus {
    Done,
    Denied,
    Failed,
    Skipped,
}

impl ExecutorStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ExecutorStatus::Done => "done",
            ExecutorStatus::Denied => "denied",
            ExecutorStatus::Failed => "failed",
            ExecutorStatus::Skipped => "skipped",
        }
    }
}

/// Argumen tool untuk satu langkah — union `NmapArgs | NucleiArgs |
/// SqlmapArgs` di TS, dibawa sebagai enum supaya tidak bisa salah bentuk.
#[derive(Debug, Clone, PartialEq)]
pub enum ToolArgs {
    Nmap(NmapArgs),
    Nuclei(NucleiArgs),
    Sqlmap(SqlmapArgs),
}

impl ToolArgs {
    /// Nama tool MCP (`run_nmap` / `run_nuclei` / `run_sqlmap`).
    pub fn tool_name(&self) -> &'static str {
        match self {
            ToolArgs::Nmap(_) => "run_nmap",
            ToolArgs::Nuclei(_) => "run_nuclei",
            ToolArgs::Sqlmap(_) => "run_sqlmap",
        }
    }

    /// Argumen sebagai JSON object — bentuk yang sama dengan yang
    /// diterima `call_tool` di TS (`Record<string, unknown>`).
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            ToolArgs::Nmap(a) => serde_json::to_value(a).unwrap_or(serde_json::Value::Null),
            ToolArgs::Nuclei(a) => serde_json::to_value(a).unwrap_or(serde_json::Value::Null),
            ToolArgs::Sqlmap(a) => serde_json::to_value(a).unwrap_or(serde_json::Value::Null),
        }
    }
}

/// Hasil persetujuan Bos — port `{approved, approvalToken?}` di TS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalOutcome {
    pub approved: bool,
    pub approval_token: Option<String>,
}

impl ApprovalOutcome {
    pub fn approved(token: impl Into<String>) -> Self {
        ApprovalOutcome { approved: true, approval_token: Some(token.into()) }
    }

    pub fn denied() -> Self {
        ApprovalOutcome { approved: false, approval_token: None }
    }
}

/// Hasil pemanggilan satu tool — port `ToolCallResult` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub open_ports: Vec<OpenPort>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nuclei_findings: Vec<NucleiFinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sqlmap_result: Option<SqlmapResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Default for ToolCallResult {
    fn default() -> Self {
        ToolCallResult {
            ok: false,
            code: None,
            params: None,
            open_ports: Vec::new(),
            nuclei_findings: Vec::new(),
            sqlmap_result: None,
            raw_output: None,
            error: None,
        }
    }
}

/// Hasil eksekusi satu langkah — port `ExecutorResult` di crew.ts
/// (flat: status + stepId + seluruh field `ToolCallResult`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutorResult {
    pub status: ExecutorStatus,
    pub step_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub open_ports: Vec<OpenPort>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub nuclei_findings: Vec<NucleiFinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sqlmap_result: Option<SqlmapResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExecutorResult {
    fn failed_with_code(step_id: &str, code: &str) -> Self {
        ExecutorResult {
            status: ExecutorStatus::Failed,
            step_id: step_id.to_string(),
            ok: false,
            code: Some(code.to_string()),
            params: None,
            open_ports: Vec::new(),
            nuclei_findings: Vec::new(),
            sqlmap_result: None,
            raw_output: None,
            error: Some(code.to_string()),
        }
    }

    fn from_tool_result(step_id: &str, result: ToolCallResult) -> Self {
        let mut error = result.error.clone();
        if !result.ok {
            if let Some(code) = &result.code {
                error = Some(code.clone());
            }
        }
        ExecutorResult {
            status: if result.ok { ExecutorStatus::Done } else { ExecutorStatus::Failed },
            step_id: step_id.to_string(),
            ok: result.ok,
            code: result.code,
            params: result.params,
            open_ports: result.open_ports,
            nuclei_findings: result.nuclei_findings,
            sqlmap_result: result.sqlmap_result,
            raw_output: result.raw_output,
            error,
        }
    }
}

/// Dependensi Executor yang di-inject — port `ExecutorDeps` di crew.ts.
/// Core sinkron, jadi trait-nya sinkron (TS memakai Promise).
pub trait ExecutorDeps {
    fn request_approval(&mut self, step: &PlanStep, args: &ToolArgs) -> ApprovalOutcome;
    fn call_tool(
        &mut self,
        tool: &str,
        args: serde_json::Value,
        approval_token: &str,
    ) -> Result<ToolCallResult, ToolError>;
}

/// Jalankan satu langkah rencana — port `runExecutorStep` di crew.ts.
/// Invarian keamanan: tool TIDAK PERNAH dipanggil tanpa persetujuan
/// Bos (token), dan langkah `manual` selalu di-skip tanpa approval.
pub fn run_executor_step(step: &PlanStep, deps: &mut dyn ExecutorDeps) -> ExecutorResult {
    if step.tool == ToolName::Manual {
        return ExecutorResult {
            status: ExecutorStatus::Skipped,
            step_id: step.id.clone(),
            ok: true,
            code: None,
            params: None,
            open_ports: Vec::new(),
            nuclei_findings: Vec::new(),
            sqlmap_result: None,
            raw_output: None,
            error: None,
        };
    }
    let tool_args: ToolArgs = match step.tool {
        ToolName::Nmap => ToolArgs::Nmap(default_nmap_args(&step.target)),
        ToolName::Nuclei => match default_nuclei_args(&step.target, step.templates.as_deref()) {
            Ok(a) => ToolArgs::Nuclei(a),
            Err(e) => return ExecutorResult::failed_with_code(&step.id, &e.code),
        },
        ToolName::Sqlmap => match default_sqlmap_args(&step.target) {
            Ok(a) => ToolArgs::Sqlmap(a),
            Err(e) => return ExecutorResult::failed_with_code(&step.id, &e.code),
        },
        ToolName::Manual => unreachable!("manual ditangani di atas"),
    };
    let approval = deps.request_approval(step, &tool_args);
    let Some(token) = approval.approval_token.filter(|_| approval.approved) else {
        return ExecutorResult::failed_with_code(&step.id, "executor.deniedByBoss")
            .with_status(ExecutorStatus::Denied);
    };
    match deps.call_tool(tool_args.tool_name(), tool_args.to_json(), &token) {
        Err(e) => ExecutorResult::failed_with_code(&step.id, &e.code),
        Ok(result) => ExecutorResult::from_tool_result(&step.id, result),
    }
}

impl ExecutorResult {
    fn with_status(mut self, status: ExecutorStatus) -> Self {
        self.status = status;
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::ToolError;

    struct RecordingDeps {
        approval: ApprovalOutcome,
        tool_result: Result<ToolCallResult, ToolError>,
        approval_calls: Vec<(String, String)>,
        tool_calls: Vec<(String, serde_json::Value, String)>,
    }

    impl RecordingDeps {
        fn new(approval: ApprovalOutcome, tool_result: Result<ToolCallResult, ToolError>) -> Self {
            RecordingDeps { approval, tool_result, approval_calls: Vec::new(), tool_calls: Vec::new() }
        }
    }

    impl ExecutorDeps for RecordingDeps {
        fn request_approval(&mut self, step: &PlanStep, args: &ToolArgs) -> ApprovalOutcome {
            self.approval_calls.push((step.id.clone(), args.tool_name().to_string()));
            self.approval.clone()
        }

        fn call_tool(
            &mut self,
            tool: &str,
            args: serde_json::Value,
            approval_token: &str,
        ) -> Result<ToolCallResult, ToolError> {
            self.tool_calls.push((tool.to_string(), args, approval_token.to_string()));
            match &self.tool_result {
                Ok(r) => Ok(r.clone()),
                Err(e) => Err(e.clone()),
            }
        }
    }

    fn nmap_step() -> PlanStep {
        PlanStep {
            id: "s1".to_string(),
            title: "Port scan".to_string(),
            tool: ToolName::Nmap,
            target: "localhost".to_string(),
            requires_approval: true,
            templates: None,
        }
    }

    fn manual_step() -> PlanStep {
        PlanStep {
            id: "s9".to_string(),
            title: "Verifikasi".to_string(),
            tool: ToolName::Manual,
            target: "localhost".to_string(),
            requires_approval: false,
            templates: None,
        }
    }

    #[test]
    fn manual_step_is_skipped_without_any_approval_or_tool_call() {
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok"), Ok(ToolCallResult::default()));
        let r = run_executor_step(&manual_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Skipped);
        assert!(r.ok);
        assert!(deps.approval_calls.is_empty());
        assert!(deps.tool_calls.is_empty());
    }

    #[test]
    fn denied_approval_never_calls_tool() {
        let mut deps = RecordingDeps::new(ApprovalOutcome::denied(), Ok(ToolCallResult::default()));
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Denied);
        assert!(!r.ok);
        assert_eq!(r.code.as_deref(), Some("executor.deniedByBoss"));
        assert_eq!(r.error.as_deref(), Some("executor.deniedByBoss"));
        assert_eq!(deps.approval_calls.len(), 1);
        assert!(deps.tool_calls.is_empty());
    }

    #[test]
    fn approved_without_token_is_denied() {
        let mut deps = RecordingDeps::new(
            ApprovalOutcome { approved: true, approval_token: None },
            Ok(ToolCallResult::default()),
        );
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Denied);
        assert!(deps.tool_calls.is_empty());
    }

    #[test]
    fn approved_step_calls_tool_with_token_and_args() {
        let mut result = ToolCallResult::default();
        result.ok = true;
        result.open_ports = vec![OpenPort {
            port: 22,
            protocol: crate::agents::Protocol::Tcp,
            state: "open".to_string(),
            service: "ssh".to_string(),
        }];
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok-123"), Ok(result));
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Done);
        assert!(r.ok);
        assert_eq!(r.open_ports.len(), 1);
        assert_eq!(deps.tool_calls.len(), 1);
        let (tool, args, token) = &deps.tool_calls[0];
        assert_eq!(tool, "run_nmap");
        assert_eq!(token, "tok-123");
        assert_eq!(args["target"], "localhost");
        assert_eq!(args["ports"], "1-1024");
        assert_eq!(args["serviceScan"], true);
    }

    #[test]
    fn nuclei_step_with_bare_hostname_fails_validation_before_approval() {
        let step = PlanStep { tool: ToolName::Nuclei, target: "localhost".to_string(), ..nmap_step() };
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok"), Ok(ToolCallResult::default()));
        let r = run_executor_step(&step, &mut deps);
        assert_eq!(r.status, ExecutorStatus::Failed);
        assert_eq!(r.code.as_deref(), Some("nuclei.invalidUrl"));
        assert!(deps.approval_calls.is_empty());
        assert!(deps.tool_calls.is_empty());
    }

    #[test]
    fn sqlmap_step_without_get_param_fails_validation() {
        let step = PlanStep {
            tool: ToolName::Sqlmap,
            target: "http://localhost/search".to_string(),
            ..nmap_step()
        };
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok"), Ok(ToolCallResult::default()));
        let r = run_executor_step(&step, &mut deps);
        assert_eq!(r.status, ExecutorStatus::Failed);
        assert_eq!(r.code.as_deref(), Some("sqlmap.needsParam"));
        assert!(deps.tool_calls.is_empty());
    }

    #[test]
    fn tool_result_with_code_becomes_failed_with_that_code() {
        let mut result = ToolCallResult::default();
        result.ok = false;
        result.code = Some("tool.nmapTimeout".to_string());
        result.error = Some("pesan asli".to_string());
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok"), Ok(result));
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Failed);
        assert_eq!(r.code.as_deref(), Some("tool.nmapTimeout"));
        assert_eq!(r.error.as_deref(), Some("tool.nmapTimeout"));
    }

    #[test]
    fn tool_result_failed_without_code_keeps_its_error() {
        let mut result = ToolCallResult::default();
        result.ok = false;
        result.error = Some("nmap: host down".to_string());
        let mut deps = RecordingDeps::new(ApprovalOutcome::approved("tok"), Ok(result));
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Failed);
        assert_eq!(r.error.as_deref(), Some("nmap: host down"));
    }

    #[test]
    fn call_tool_error_becomes_failed_with_its_code() {
        let mut deps = RecordingDeps::new(
            ApprovalOutcome::approved("tok"),
            Err(ToolError::with_detail("tool.nmapFailed", "boom")),
        );
        let r = run_executor_step(&nmap_step(), &mut deps);
        assert_eq!(r.status, ExecutorStatus::Failed);
        assert_eq!(r.code.as_deref(), Some("tool.nmapFailed"));
    }

    #[test]
    fn unknown_tool_string_is_rejected_at_deserialization() {
        let raw = r#"{"id":"s1","title":"X","tool":"teleport","target":"localhost","requiresApproval":true}"#;
        let parsed: Result<PlanStep, _> = serde_json::from_str(raw);
        assert!(parsed.is_err(), "tool tak dikenal harus ditolak enum ToolName (fail closed)");
        assert_eq!(ToolName::from_str("teleport"), None);
    }
}
