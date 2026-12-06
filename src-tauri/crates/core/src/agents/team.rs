//! Tim AI 4-agen — port `src/agents/team.ts` (definisi + `planFromCommand`).
//!
//! `TEAM` disalin VERBATIM (id, name, role, goal, backstory,
//! modelPriority). `planFromCommand` deterministik, tanpa LLM.

use std::sync::LazyLock;

use regex::Regex;

use super::{Plan, PlanStep, ToolName};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentId {
    Planner,
    Executor,
    Analyst,
    Reporter,
}

impl AgentId {
    pub fn as_str(&self) -> &'static str {
        match self {
            AgentId::Planner => "planner",
            AgentId::Executor => "executor",
            AgentId::Analyst => "analyst",
            AgentId::Reporter => "reporter",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentDef {
    pub id: AgentId,
    pub name: &'static str,
    pub role: &'static str,
    pub goal: &'static str,
    pub backstory: &'static str,
    /// Model prioritas (Free Tier First) — lihat `src/llm/router.ts`.
    pub model_priority: &'static [&'static str],
}

pub static TEAM: &[AgentDef] = &[
    AgentDef {
        id: AgentId::Planner,
        name: "Planner",
        role: "Strategist",
        goal: "Memecah perintah Bos menjadi rencana pemindaian yang aman, berurutan, dan dalam scope.",
        backstory: "Perencana operasi bug bounty senior. Ia tidak pernah memasukkan target di luar scope, dan selalu menandai langkah ofensif sebagai butuh persetujuan.",
        model_priority: &["gemini:free", "ollama:local"],
    },
    AgentDef {
        id: AgentId::Executor,
        name: "Executor",
        role: "Tool Executor",
        goal: "Menjalankan tool (Nmap, Nuclei, SQLMap) via MCP — hanya setelah Bos menyetujui.",
        backstory: "Operator tool yang disiplin. Ia menolak menjalankan perintah apa pun tanpa token persetujuan yang valid dari UI Bos.",
        model_priority: &["deepseek:cheap", "codex:cli"],
    },
    AgentDef {
        id: AgentId::Analyst,
        name: "Analyst",
        role: "Validator",
        goal: "Menganalisis output tool, memverifikasi kerentanan, menyaring false positive.",
        backstory: "Analis yang skeptis. Sebuah temuan bukan kerentanan sampai bisa direproduksi — ia membuang false positive tanpa ragu.",
        model_priority: &["deepseek:reasoning", "ollama:local"],
    },
    AgentDef {
        id: AgentId::Reporter,
        name: "Reporter",
        role: "Report Writer",
        goal: "Menyusun draf laporan bug bounty sesuai format platform (HackerOne, dll.).",
        backstory: "Penulis laporan yang rapi. Ia menulis draf yang bisa dikirim, lengkap dengan langkah reproduksi dan dampak — tapi tidak pernah mengirim sendiri.",
        model_priority: &["claude:credit", "gemini:free"],
    },
];

static VERB_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:pindai|scan|periksa|uji|test)\s+([a-z0-9.-]+)").unwrap()
});
static DOMAIN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b([a-z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)\b").unwrap()
});

/// Ekstrak target paling mungkin dari perintah Bos — port `extractTarget`.
fn extract_target(command: &str) -> String {
    if let Some(caps) = VERB_RE.captures(command) {
        if let Some(m) = caps.get(1) {
            return m.as_str().to_ascii_lowercase();
        }
    }
    if let Some(caps) = DOMAIN_RE.captures(command) {
        if let Some(m) = caps.get(1) {
            return m.as_str().to_ascii_lowercase();
        }
    }
    "localhost".to_string()
}

/// Planner Fase 1 — deterministik, tanpa LLM. Port `planFromCommand`.
/// Kata kunci perintah → langkah. Semua langkah tool ditandai
/// `requiresApproval: true`.
pub fn plan_from_command(command: &str) -> Plan {
    let target = extract_target(command);
    let lower = command.to_ascii_lowercase();
    let mut steps: Vec<PlanStep> = vec![PlanStep {
        id: "s1".to_string(),
        title: format!("Port scan {target}"),
        tool: ToolName::Nmap,
        target: target.clone(),
        requires_approval: true,
        templates: None,
    }];

    if lower.contains("xss")
        || lower.contains("sqli")
        || lower.contains("sql")
        || lower.contains("nuclei")
        || lower.contains("vuln")
        || lower.contains("kerentanan")
    {
        steps.push(PlanStep {
            id: "s2".to_string(),
            title: format!("Template scan {target} (Nuclei)"),
            tool: ToolName::Nuclei,
            target: format!("http://{target}"),
            requires_approval: true,
            templates: Some("http/technologies".to_string()),
        });
    }
    if lower.contains("sqli") || lower.contains("sql") {
        steps.push(PlanStep {
            id: "s3".to_string(),
            title: format!("Uji injeksi SQL pada {target}"),
            tool: ToolName::Sqlmap,
            target: format!("http://{target}/search?q=test"),
            requires_approval: true,
            templates: None,
        });
    }
    let next = steps.len() + 1;
    steps.push(PlanStep {
        id: format!("s{next}"),
        title: "Verifikasi temuan (Analyst) + draf laporan (Reporter)".to_string(),
        tool: ToolName::Manual,
        target: target.clone(),
        requires_approval: false,
        templates: None,
    });
    Plan {
        command: command.to_string(),
        target,
        steps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn team_has_four_agents_verbatim() {
        assert_eq!(TEAM.len(), 4);
        let ids: Vec<&str> = TEAM.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, vec!["planner", "executor", "analyst", "reporter"]);
        assert_eq!(TEAM[0].role, "Strategist");
        assert_eq!(TEAM[1].role, "Tool Executor");
        assert_eq!(TEAM[2].role, "Validator");
        assert_eq!(TEAM[3].role, "Report Writer");
        assert_eq!(TEAM[0].model_priority, &["gemini:free", "ollama:local"]);
        assert_eq!(TEAM[1].model_priority, &["deepseek:cheap", "codex:cli"]);
        assert_eq!(TEAM[2].model_priority, &["deepseek:reasoning", "ollama:local"]);
        assert_eq!(TEAM[3].model_priority, &["claude:credit", "gemini:free"]);
        assert!(TEAM[0]
            .goal
            .starts_with("Memecah perintah Bos menjadi rencana"));
    }

    #[test]
    fn plan_from_command_plain_scan() {
        let plan = plan_from_command("Pindai localhost untuk port terbuka");
        assert_eq!(plan.target, "localhost");
        assert_eq!(plan.steps.len(), 2);
        assert_eq!(plan.steps[0].tool, ToolName::Nmap);
        assert_eq!(plan.steps[0].target, "localhost");
        assert!(plan.steps[0].requires_approval);
        assert_eq!(plan.steps[1].tool, ToolName::Manual);
        assert!(!plan.steps[1].requires_approval);
    }

    #[test]
    fn plan_from_command_extracts_domain() {
        let plan = plan_from_command("periksa example.com");
        assert_eq!(plan.target, "example.com");
        let plan2 = plan_from_command("tolong scan acme.co.id dong");
        assert_eq!(plan2.target, "acme.co.id");
    }

    #[test]
    fn plan_from_command_no_target_defaults_localhost() {
        let plan = plan_from_command("halo, apa kabar?");
        assert_eq!(plan.target, "localhost");
    }

    #[test]
    fn plan_from_command_xss_adds_nuclei() {
        // Catatan: kata kerja harus langsung diikuti host — "uji kerentanan"
        // akan menangkap "kerentanan" sebagai target (perilaku TS yang sama).
        let plan = plan_from_command("pindai example.com untuk kerentanan xss");
        assert_eq!(plan.target, "example.com");
        assert_eq!(plan.steps.len(), 3);
        assert_eq!(plan.steps[1].tool, ToolName::Nuclei);
        assert_eq!(plan.steps[1].target, "http://example.com");
        assert_eq!(plan.steps[1].templates.as_deref(), Some("http/technologies"));
    }

    #[test]
    fn plan_from_command_sqli_adds_nuclei_and_sqlmap() {
        let plan = plan_from_command("pindai example.com, uji sqli");
        assert_eq!(plan.target, "example.com");
        assert_eq!(plan.steps.len(), 4);
        assert_eq!(plan.steps[1].tool, ToolName::Nuclei);
        assert_eq!(plan.steps[2].tool, ToolName::Sqlmap);
        assert_eq!(plan.steps[2].target, "http://example.com/search?q=test");
        assert_eq!(plan.steps[3].id, "s4");
    }

    #[test]
    fn plan_from_command_sql_keyword_alone() {
        let plan = plan_from_command("cek sql injection example.com");
        assert!(plan.steps.iter().any(|s| s.tool == ToolName::Sqlmap));
    }
}
