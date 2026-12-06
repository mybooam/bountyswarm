//! Tipe crew — port tipe dari `electron/preload.ts` (`Plan`, `PlanStep`)
//! dan `src/agents/crew.ts` (`Finding`, `AnalysisResult`, dst.) serta
//! tipe hasil tool minimal (`OpenPort`, `NucleiFinding`, `SqlmapFinding`).

use serde::{Deserialize, Serialize};

pub mod crew;
pub mod executor;
pub mod team;

/// Nama tool — sama dengan `PlanStep['tool']` di preload.ts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolName {
    Nmap,
    Nuclei,
    Sqlmap,
    Manual,
}

impl ToolName {
    pub fn as_str(&self) -> &'static str {
        match self {
            ToolName::Nmap => "nmap",
            ToolName::Nuclei => "nuclei",
            ToolName::Sqlmap => "sqlmap",
            ToolName::Manual => "manual",
        }
    }

    pub fn from_str(s: &str) -> Option<ToolName> {
        match s {
            "nmap" => Some(ToolName::Nmap),
            "nuclei" => Some(ToolName::Nuclei),
            "sqlmap" => Some(ToolName::Sqlmap),
            "manual" => Some(ToolName::Manual),
            _ => None,
        }
    }
}

/// Satu langkah rencana — port `PlanStep` di preload.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlanStep {
    pub id: String,
    pub title: String,
    pub tool: ToolName,
    pub target: String,
    #[serde(rename = "requiresApproval")]
    pub requires_approval: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub templates: Option<String>,
}

/// Rencana pemindaian — port `Plan` di preload.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub command: String,
    pub target: String,
    pub steps: Vec<PlanStep>,
}

/// Tingkat keparahan temuan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Critical,
    High,
    Medium,
    Low,
    Info,
}

impl Severity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Severity::Critical => "critical",
            Severity::High => "high",
            Severity::Medium => "medium",
            Severity::Low => "low",
            Severity::Info => "info",
        }
    }

    pub fn from_str(s: &str) -> Option<Severity> {
        match s {
            "critical" => Some(Severity::Critical),
            "high" => Some(Severity::High),
            "medium" => Some(Severity::Medium),
            "low" => Some(Severity::Low),
            "info" => Some(Severity::Info),
            _ => None,
        }
    }
}

/// Keyakinan temuan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Confidence {
    High,
    Medium,
    Low,
}

impl Confidence {
    pub fn as_str(&self) -> &'static str {
        match self {
            Confidence::High => "high",
            Confidence::Medium => "medium",
            Confidence::Low => "low",
        }
    }

    pub fn from_str(s: &str) -> Option<Confidence> {
        match s {
            "high" => Some(Confidence::High),
            "medium" => Some(Confidence::Medium),
            "low" => Some(Confidence::Low),
            _ => None,
        }
    }
}

/// Temuan — keenam field WAJIB (sama dengan `Finding` di crew.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub title: String,
    pub severity: Severity,
    pub confidence: Confidence,
    pub evidence: String,
    pub reproduction: String,
    pub recommendation: String,
}

/// Temuan yang dibuang — port `DiscardedFinding` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscardedFinding {
    pub title: String,
    pub reason: String,
}

/// Sumber hasil agen — `'llm' | 'template-fallback'`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PlanSource {
    #[serde(rename = "llm")]
    Llm,
    #[serde(rename = "template-fallback")]
    TemplateFallback,
}

/// Hasil Planner — port `PlannerResult` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlannerResult {
    pub plan: Plan,
    pub source: PlanSource,
    #[serde(rename = "fallbackReason", skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

/// Hasil Analyst — port `AnalysisResult` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnalysisResult {
    pub findings: Vec<Finding>,
    pub discarded: Vec<DiscardedFinding>,
    pub source: PlanSource,
    #[serde(rename = "fallbackReason", skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

/// Hasil Reporter — port `ReportResult` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReportResult {
    pub markdown: String,
    pub source: PlanSource,
    #[serde(rename = "fallbackReason", skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

/// Port terbuka — port `OpenPort` di `src/tools/nmap.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpenPort {
    pub port: u16,
    pub protocol: Protocol,
    pub state: String,
    pub service: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Tcp,
    Udp,
}

impl Protocol {
    pub fn as_str(&self) -> &'static str {
        match self {
            Protocol::Tcp => "tcp",
            Protocol::Udp => "udp",
        }
    }
}

/// Temuan Nuclei — port `NucleiFinding` di `src/tools/nuclei.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NucleiFinding {
    #[serde(rename = "templateId")]
    pub template_id: String,
    pub name: String,
    pub severity: String,
    #[serde(rename = "matchedAt")]
    pub matched_at: String,
    pub host: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Temuan SQLMap — port `SqlmapFinding` di `src/tools/sqlmap.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlmapFinding {
    pub parameter: String,
    #[serde(rename = "type")]
    pub finding_type: String,
    pub title: String,
}

/// Hasil SQLMap — bentuk data saja (runner-nya T5).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SqlmapResult {
    pub vulnerable: bool,
    pub findings: Vec<SqlmapFinding>,
}

/// Input hasil tool untuk Analyst — port `ToolResultInput` di crew.ts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolResultInput {
    #[serde(rename = "stepId")]
    pub step_id: String,
    pub tool: String,
    pub target: String,
    pub status: String,
    #[serde(rename = "openPorts")]
    pub open_ports: Vec<OpenPort>,
    #[serde(rename = "nucleiFindings", default, skip_serializing_if = "Option::is_none")]
    pub nuclei_findings: Option<Vec<NucleiFinding>>,
    #[serde(rename = "sqlmapResult", default, skip_serializing_if = "Option::is_none")]
    pub sqlmap_result: Option<SqlmapResult>,
    #[serde(rename = "rawOutput", default, skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<String>,
}
