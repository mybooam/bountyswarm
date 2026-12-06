//! Crew — port `src/agents/crew.ts` (Planner / Analyst / Reporter).
//!
//! Executor TIDAK di-port di T4 (T5: tool runners). Prompt builder,
//! parser, dan fallback lokal disalin setia dari TS; pemotongan string
//! memakai karakter Unicode (TS memakai UTF-16 code unit — sama untuk
//! semua teks ASCII biasa).

use std::sync::LazyLock;

use regex::Regex;

use super::team::{plan_from_command, AgentDef, AgentId, TEAM};
use super::{
    AnalysisResult, Confidence, DiscardedFinding, Finding, Plan, PlanSource, PlanStep,
    PlannerResult, ReportResult, Severity, ToolName, ToolResultInput,
};
use crate::llm::LlmGenerate;
use crate::validate::is_allowed_target;

/// Potong string ke `max` karakter (TS: `slice(0, max)`).
fn trunc(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn trunc_trimmed(s: &str, max: usize) -> String {
    trunc(s.trim(), max)
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

pub fn build_planner_prompt(command: &str, agent: &AgentDef) -> String {
    [
        format!("You are {}, {} in a local bug-bounty team.", agent.name, agent.role),
        format!("Goal: {}", agent.goal),
        format!("Backstory: {}", agent.backstory),
        String::new(),
        "Boss command:".to_string(),
        command.to_string(),
        String::new(),
        "Break the command into a safe, ordered scan plan. Reply with JSON ONLY, no other text, in exactly this shape:".to_string(),
        "{\"target\": \"<hostname or localhost>\", \"steps\": [{\"title\": \"<short step title>\", \"tool\": \"nmap\" | \"nuclei\" | \"sqlmap\" | \"manual\", \"target\": \"<same target>\"}]}".to_string(),
        "Rules:".to_string(),
        "- Use only the four tools listed. \"manual\" is for verification and reporting steps.".to_string(),
        "- Start with a port scan (nmap) unless the command says otherwise.".to_string(),
        "- Add a nuclei step when the command mentions XSS, SQLi, or vulnerabilities. Its target must be an http(s) URL, e.g. \"http://<host>\".".to_string(),
        "- Add a sqlmap step only when the command mentions SQL injection. Its target must be an http(s) URL WITH a GET parameter, e.g. \"http://<host>/search?q=test\".".to_string(),
        "- End with one manual step: verification by the Analyst and a draft report by the Reporter.".to_string(),
        "- The target must be a single host from the command, or \"localhost\".".to_string(),
    ]
    .join("\n")
}

static GET_PARAM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[?&][^=&]+=[^&]*").unwrap());

/// Target langkah — port `stepTarget` di TS: nmap/manual pakai host;
/// nuclei/sqlmap pakai URL (dibangun dari host bila LLM tidak memberinya).
fn step_target(tool: ToolName, raw: Option<&str>, plan_target: &str) -> String {
    if tool != ToolName::Nuclei && tool != ToolName::Sqlmap {
        return plan_target.to_string();
    }
    let candidate = raw.map(str::trim).unwrap_or("");
    if !candidate.is_empty() {
        if let Ok(u) = url::Url::parse(candidate) {
            if (u.scheme() == "http" || u.scheme() == "https")
                && u.host_str()
                    .map(is_allowed_target)
                    .unwrap_or(false)
            {
                if tool == ToolName::Sqlmap {
                    let search = format!("?{}", u.query().unwrap_or(""));
                    if !GET_PARAM_RE.is_match(&search) {
                        return format!("http://{plan_target}/search?q=test");
                    }
                }
                return u.to_string();
            }
        }
    }
    if tool == ToolName::Nuclei {
        format!("http://{plan_target}")
    } else {
        format!("http://{plan_target}/search?q=test")
    }
}

/// Parse output LLM menjadi Plan — port `parsePlanJson` di TS.
/// JSON murni atau blok ```json; maks 8 step; `requiresApproval`
/// DIPAKSA true untuk non-manual di kode; target tak lolos
/// `isAllowedTarget` diganti target dari perintah.
pub fn parse_plan_json(raw: &str, command: &str) -> Result<Plan, String> {
    let start = raw
        .find('{')
        .ok_or_else(|| "Output Planner bukan JSON (tidak ada objek JSON yang ditemukan).".to_string())?;
    let end = raw
        .rfind('}')
        .ok_or_else(|| "Output Planner bukan JSON (tidak ada objek JSON yang ditemukan).".to_string())?;
    if end <= start {
        return Err("Output Planner bukan JSON (tidak ada objek JSON yang ditemukan).".to_string());
    }
    let parsed: serde_json::Value = serde_json::from_str(&raw[start..=end])
        .map_err(|_| "Output Planner bukan JSON yang valid.".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "Output Planner bukan objek JSON.".to_string())?;
    let raw_steps = obj
        .get("steps")
        .and_then(|s| s.as_array())
        .filter(|a| !a.is_empty())
        .ok_or_else(|| "Output Planner tidak berisi steps.".to_string())?;
    let fallback_target = plan_from_command(command).target;
    let target = match obj.get("target").and_then(|t| t.as_str()) {
        Some(t) if is_allowed_target(t) => t.to_ascii_lowercase(),
        _ => fallback_target,
    };
    let steps: Vec<PlanStep> = raw_steps
        .iter()
        .take(8)
        .enumerate()
        .map(|(i, s)| {
            let step = s.as_object();
            let tool = step
                .and_then(|o| o.get("tool"))
                .and_then(|t| t.as_str())
                .and_then(ToolName::from_str)
                .unwrap_or(ToolName::Manual);
            let title = step
                .and_then(|o| o.get("title"))
                .and_then(|t| t.as_str())
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(|t| trunc(t, 200))
                .unwrap_or_else(|| format!("Langkah {} ({})", i + 1, tool.as_str()));
            let templates = if tool == ToolName::Nuclei {
                step.and_then(|o| o.get("templates"))
                    .and_then(|t| t.as_str())
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(|t| trunc(t, 500))
            } else {
                None
            };
            PlanStep {
                id: format!("s{}", i + 1),
                title,
                tool,
                target: step_target(
                    tool,
                    step.and_then(|o| o.get("target")).and_then(|t| t.as_str()),
                    &target,
                ),
                // Selalu true untuk tool — tidak bisa dinegosiasikan oleh LLM.
                requires_approval: tool != ToolName::Manual,
                templates,
            }
        })
        .collect();
    Ok(Plan {
        command: command.to_string(),
        target,
        steps,
    })
}

/// Tugas Planner — port `runPlannerTask`: LLM gagal → template lokal
/// + `fallbackReason`.
pub fn run_planner_task(command: &str, llm: &dyn LlmGenerate) -> PlannerResult {
    let planner = TEAM.iter().find(|a| a.id == AgentId::Planner).unwrap();
    let outcome = llm
        .generate(&build_planner_prompt(command, planner))
        .and_then(|raw| parse_plan_json(&raw, command).map_err(crate::llm::LlmError::Other));
    match outcome {
        Ok(plan) => PlannerResult {
            plan,
            source: PlanSource::Llm,
            fallback_reason: None,
        },
        Err(err) => PlannerResult {
            plan: plan_from_command(command),
            source: PlanSource::TemplateFallback,
            fallback_reason: Some(err.to_string()),
        },
    }
}

// ---------------------------------------------------------------------------
// Analyst
// ---------------------------------------------------------------------------

const SEVERITIES: [&str; 5] = ["critical", "high", "medium", "low", "info"];
const CONFIDENCES: [&str; 3] = ["high", "medium", "low"];

pub fn build_analyst_prompt(results: &[ToolResultInput], agent: &AgentDef) -> String {
    let mut lines: Vec<String> = vec![
        format!("You are {}, {} in a local bug-bounty team.", agent.name, agent.role),
        format!("Goal: {}", agent.goal),
        format!("Backstory: {}", agent.backstory),
        String::new(),
        "Tool results to verify:".to_string(),
    ];
    for r in results {
        if r.tool == "run_nuclei" || r.tool == "nuclei" {
            let f = r
                .nuclei_findings
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .map(|x| format!("{} [{}] {} at {}", x.template_id, x.severity, x.name, x.matched_at))
                .collect::<Vec<_>>()
                .join("; ");
            let f = if f.is_empty() {
                "(tidak ada template yang cocok)".to_string()
            } else {
                f
            };
            lines.push(format!("- nuclei pada {} [{}]: {}", r.target, r.status, f));
        } else if r.tool == "run_sqlmap" || r.tool == "sqlmap" {
            let s = r.sqlmap_result.as_ref();
            let f = s
                .map(|s| {
                    s.findings
                        .iter()
                        .map(|x| format!("{} is {} ({})", x.parameter, x.finding_type, x.title))
                        .collect::<Vec<_>>()
                        .join("; ")
                })
                .filter(|f| !f.is_empty())
                .unwrap_or_else(|| "(tidak ada parameter yang terbukti rentan)".to_string());
            lines.push(format!(
                "- sqlmap pada {} [{}]: vulnerable={}; {}",
                r.target,
                r.status,
                s.map(|s| s.vulnerable).unwrap_or(false),
                f
            ));
        } else {
            let ports = if r.open_ports.is_empty() {
                "(tidak ada port terbuka)".to_string()
            } else {
                r.open_ports
                    .iter()
                    .map(|p| format!("{}/{} {} {}", p.port, p.protocol.as_str(), p.state, p.service))
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            lines.push(format!("- {} pada {} [{}]: {}", r.tool, r.target, r.status, ports));
        }
    }
    lines.extend([
        String::new(),
        "Verify each result as a potential finding. Reply with JSON ONLY, no other text, in exactly this shape:".to_string(),
        "{\"findings\": [{\"title\": \"...\", \"severity\": \"critical|high|medium|low|info\", \"confidence\": \"high|medium|low\", \"evidence\": \"what proves it\", \"reproduction\": \"how to reproduce\", \"recommendation\": \"how to fix\"}], \"discarded\": [{\"title\": \"...\", \"reason\": \"why this is not a real finding\"}]}".to_string(),
        "Rules:".to_string(),
        "- Only OPEN ports with evidence become findings. Closed/filtered ports are not findings.".to_string(),
        "- A Nuclei template match is evidence of the matched issue — report it with the template severity, confidence medium unless the match proves exploitation.".to_string(),
        "- A sqlmap \"is vulnerable\" result is a high severity finding; \"not injectable\" is NOT a finding — put it in discarded.".to_string(),
        "- Do NOT invent vulnerabilities or CVE numbers — without service-version data, say what is actually exposed.".to_string(),
        "- Exposed databases (3306, 5432, 6379, 27017) and cleartext admin protocols (telnet 23, ftp 21) are high severity.".to_string(),
        "- SSH (22) and HTTP (80/443) exposed to the network are medium at most without further evidence.".to_string(),
        "- If there are no findings at all, return empty findings and an empty discarded list.".to_string(),
    ]);
    lines.join("\n")
}

pub fn parse_analysis_json(raw: &str) -> Result<(Vec<Finding>, Vec<DiscardedFinding>), String> {
    let start = raw
        .find('{')
        .ok_or_else(|| "Output Analyst bukan JSON.".to_string())?;
    let end = raw
        .rfind('}')
        .ok_or_else(|| "Output Analyst bukan JSON.".to_string())?;
    if end <= start {
        return Err("Output Analyst bukan JSON.".to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&raw[start..=end]).map_err(|_| "Output Analyst bukan JSON yang valid.".to_string())?;
    let obj = parsed.as_object();
    let empty = serde_json::Map::new();
    let obj = obj.unwrap_or(&empty);
    let mut findings: Vec<Finding> = Vec::new();
    if let Some(arr) = obj.get("findings").and_then(|f| f.as_array()) {
        for f in arr.iter().take(20) {
            let item = match f.as_object() {
                Some(o) => o,
                None => continue,
            };
            let title = item
                .get("title")
                .and_then(|t| t.as_str())
                .map(str::trim)
                .map(|t| trunc(t, 200))
                .unwrap_or_default();
            let evidence = item
                .get("evidence")
                .and_then(|t| t.as_str())
                .map(str::trim)
                .map(|t| trunc(t, 500))
                .unwrap_or_default();
            if title.is_empty() || evidence.is_empty() {
                continue;
            }
            findings.push(Finding {
                title,
                severity: item
                    .get("severity")
                    .and_then(|s| s.as_str())
                    .and_then(Severity::from_str)
                    .filter(|s| SEVERITIES.contains(&s.as_str()))
                    .unwrap_or(Severity::Low),
                confidence: item
                    .get("confidence")
                    .and_then(|s| s.as_str())
                    .and_then(Confidence::from_str)
                    .filter(|c| CONFIDENCES.contains(&c.as_str()))
                    .unwrap_or(Confidence::Low),
                evidence,
                reproduction: item
                    .get("reproduction")
                    .and_then(|t| t.as_str())
                    .map(str::trim)
                    .map(|t| trunc(t, 500))
                    .unwrap_or_default(),
                recommendation: item
                    .get("recommendation")
                    .and_then(|t| t.as_str())
                    .map(str::trim)
                    .map(|t| trunc(t, 500))
                    .unwrap_or_default(),
            });
        }
    }
    let mut discarded: Vec<DiscardedFinding> = Vec::new();
    if let Some(arr) = obj.get("discarded").and_then(|d| d.as_array()) {
        for d in arr.iter().take(20) {
            let item = match d.as_object() {
                Some(o) => o,
                None => continue,
            };
            if let (Some(title), Some(reason)) = (
                item.get("title").and_then(|t| t.as_str()),
                item.get("reason").and_then(|t| t.as_str()),
            ) {
                discarded.push(DiscardedFinding {
                    title: trunc_trimmed(title, 200),
                    reason: trunc_trimmed(reason, 300),
                });
            }
        }
    }
    Ok((findings, discarded))
}

/// Peta port -> (severity, rekomendasi) untuk analisis lokal tanpa LLM.
/// Judul + rekomendasi disalin VERBATIM dari `PORT_RULES` TS.
fn port_rule(port: u16) -> Option<(Severity, &'static str, &'static str)> {
    match port {
        21 => Some((
            Severity::Medium,
            "FTP terbuka (cleartext)",
            "Nonaktifkan FTP atau ganti ke SFTP; jangan kirim kredensial tanpa enkripsi.",
        )),
        23 => Some((
            Severity::High,
            "Telnet terbuka (cleartext, tanpa enkripsi)",
            "Nonaktifkan Telnet sepenuhnya; ganti ke SSH.",
        )),
        22 => Some((
            Severity::Medium,
            "SSH terbuka ke jaringan",
            "Batasi akses SSH (firewall / allowlist IP), matikan login password, pakai key + fail2ban.",
        )),
        80 => Some((
            Severity::Info,
            "HTTP terbuka",
            "Pastikan HTTP mengalihkan ke HTTPS dan tidak menyajikan panel admin.",
        )),
        443 => Some((
            Severity::Info,
            "HTTPS terbuka",
            "Periksa konfigurasi TLS dan header keamanan.",
        )),
        3306 => Some((
            Severity::High,
            "MySQL terbuka ke jaringan",
            "Jangan expose database ke internet; bind ke localhost / jaringan privat + firewall.",
        )),
        5432 => Some((
            Severity::High,
            "PostgreSQL terbuka ke jaringan",
            "Jangan expose database ke internet; bind ke localhost / jaringan privat + firewall.",
        )),
        6379 => Some((
            Severity::High,
            "Redis terbuka ke jaringan",
            "Bind Redis ke localhost, aktifkan AUTH + TLS; jangan expose tanpa password.",
        )),
        27017 => Some((
            Severity::High,
            "MongoDB terbuka ke jaringan",
            "Aktifkan autentikasi, bind ke jaringan privat, jangan expose tanpa password.",
        )),
        _ => None,
    }
}

/// Analisis lokal berbasis aturan — port `analyzeLocally` di TS.
/// Confidence selalu `low` untuk port (belum diverifikasi LLM).
pub fn analyze_locally(results: &[ToolResultInput]) -> (Vec<Finding>, Vec<DiscardedFinding>) {
    let mut findings: Vec<Finding> = Vec::new();
    let mut discarded: Vec<DiscardedFinding> = Vec::new();
    for r in results {
        if r.status != "done" {
            continue;
        }
        for p in &r.open_ports {
            let rule = port_rule(p.port);
            findings.push(Finding {
                title: match rule {
                    Some((_, title, _)) => format!("{title} pada {}:{}", r.target, p.port),
                    None => format!(
                        "Port {}/{} ({}) terbuka pada {}",
                        p.port,
                        p.protocol.as_str(),
                        p.service,
                        r.target
                    ),
                },
                severity: rule.map(|(s, _, _)| s).unwrap_or(Severity::Info),
                confidence: Confidence::Low,
                evidence: format!(
                    "nmap: {}/{} {} {} pada {} (analisis lokal — belum diverifikasi LLM, perlu verifikasi manual).",
                    p.port,
                    p.protocol.as_str(),
                    p.state,
                    p.service,
                    r.target
                ),
                reproduction: format!("nmap -Pn -sT -p {} {}", p.port, r.target),
                recommendation: match rule {
                    Some((_, _, rec)) => rec.to_string(),
                    None => "Verifikasi layanan apa yang mendengarkan di port ini dan batasi aksesnya bila tidak perlu diekspos."
                        .to_string(),
                },
            });
        }
        for f in r.nuclei_findings.as_deref().unwrap_or(&[]) {
            findings.push(Finding {
                title: format!("{} ({}) pada {}", f.name, f.template_id, f.matched_at),
                severity: Severity::from_str(&f.severity).unwrap_or(Severity::Info),
                confidence: Confidence::Medium,
                evidence: format!(
                    "Nuclei: template {} cocok pada {} (host {}).{} (analisis lokal — belum diverifikasi LLM).",
                    f.template_id,
                    f.matched_at,
                    f.host,
                    f.description
                        .as_deref()
                        .map(|d| format!(" {d}"))
                        .unwrap_or_default()
                ),
                reproduction: format!("nuclei -u {} -t {}", r.target, f.template_id),
                recommendation: "Periksa hasil template dan perbaiki sesuai panduan template yang cocok."
                    .to_string(),
            });
        }
        if let Some(sql) = r.sqlmap_result.as_ref() {
            if sql.vulnerable {
                for sf in &sql.findings {
                    findings.push(Finding {
                        title: format!(
                            "SQL injection pada parameter {} ({})",
                            sf.parameter, r.target
                        ),
                        severity: Severity::High,
                        confidence: Confidence::Medium,
                        evidence: format!(
                            "sqlmap: parameter {} is {} — {} (analisis lokal — belum diverifikasi LLM).",
                            sf.parameter, sf.finding_type, sf.title
                        ),
                        reproduction: format!("sqlmap -u \"{}\" --batch --level=1", r.target),
                        recommendation: "Gunakan parameterized queries / prepared statements; jangan gabungkan input pengguna ke SQL; validasi dan escape input."
                            .to_string(),
                    });
                }
            } else if r.tool == "run_sqlmap" || r.tool == "sqlmap" {
                discarded.push(DiscardedFinding {
                    title: format!("SQL injection pada {}", r.target),
                    reason: "sqlmap (level 1): tidak ada parameter yang terbukti rentan.".to_string(),
                });
            }
        } else if r.tool == "run_sqlmap" || r.tool == "sqlmap" {
            discarded.push(DiscardedFinding {
                title: format!("SQL injection pada {}", r.target),
                reason: "sqlmap (level 1): tidak ada parameter yang terbukti rentan.".to_string(),
            });
        }
    }
    (findings, discarded)
}

/// Tugas Analyst — port `runAnalystTask`.
pub fn run_analyst_task(results: &[ToolResultInput], llm: &dyn LlmGenerate) -> AnalysisResult {
    let analyst = TEAM.iter().find(|a| a.id == AgentId::Analyst).unwrap();
    let outcome = llm
        .generate(&build_analyst_prompt(results, analyst))
        .and_then(|raw| parse_analysis_json(&raw).map_err(crate::llm::LlmError::Other));
    match outcome {
        Ok((findings, discarded)) => AnalysisResult {
            findings,
            discarded,
            source: PlanSource::Llm,
            fallback_reason: None,
        },
        Err(err) => {
            let (findings, discarded) = analyze_locally(results);
            AnalysisResult {
                findings,
                discarded,
                source: PlanSource::TemplateFallback,
                fallback_reason: Some(err.to_string()),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Reporter
// ---------------------------------------------------------------------------

pub fn build_reporter_prompt(findings: &[Finding], target: &str, agent: &AgentDef) -> String {
    let body = if findings.is_empty() {
        "(tidak ada temuan terverifikasi)".to_string()
    } else {
        findings
            .iter()
            .enumerate()
            .map(|(i, f)| {
                format!(
                    "{}. [{}/{}] {}\n   Evidence: {}\n   Reproduction: {}\n   Recommendation: {}",
                    i + 1,
                    f.severity.as_str(),
                    f.confidence.as_str(),
                    f.title,
                    f.evidence,
                    f.reproduction,
                    f.recommendation
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    [
        format!("You are {}, {} in a local bug-bounty team.", agent.name, agent.role),
        format!("Goal: {}", agent.goal),
        format!("Backstory: {}", agent.backstory),
        String::new(),
        format!("Target: {target}"),
        "Verified findings:".to_string(),
        body,
        String::new(),
        "Write a bug bounty report draft in HackerOne format, as Markdown. Reply with the Markdown ONLY, no other text.".to_string(),
        "Structure: # Title (one clear title) — ## Summary — ## Severity (overall) — ## Steps to Reproduce (numbered, concrete) — ## Impact — ## Remediation — ## Findings (one subsection per finding with its evidence).".to_string(),
        "Rules: only include verified findings above; do not invent vulnerabilities, CVEs, or impact you cannot support; if there are no findings, say so plainly and recommend next steps.".to_string(),
    ]
    .join("\n")
}

/// Laporan lokal — port `buildReportLocally` di TS (struktur Markdown persis).
/// Severity tertinggi = yang pertama setelah sort leksikografis (quirk TS).
pub fn build_report_locally(findings: &[Finding], target: &str) -> String {
    let date = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mut lines: Vec<String> = vec![
        format!("# Laporan Bug Bounty — {target}"),
        String::new(),
        format!("**Target:** {target}  "),
        format!("**Tanggal:** {date}  "),
        "**Status:** DRAF — belum dikirim (dibuat BountySwarm, perlu persetujuan Bos)".to_string(),
        String::new(),
        "## Summary".to_string(),
        String::new(),
    ];
    if findings.is_empty() {
        lines.push("Pemindaian tidak menemukan port terbuka yang terverifikasi sebagai temuan pada target ini. Tidak ada laporan kerentanan yang diajukan dari hasil ini.".to_string());
    } else {
        let mut sevs: Vec<&str> = findings.iter().map(|f| f.severity.as_str()).collect();
        sevs.sort();
        let top = sevs[0];
        lines.push(format!(
            "Ditemukan {} temuan terverifikasi pada {target}. Tingkat keparahan tertinggi: **{top}**.",
            findings.len()
        ));
        lines.push(String::new());
        lines.push("## Severity".to_string());
        lines.push(String::new());
        lines.push(format!("Overall: **{top}**"));
        lines.push(String::new());
        lines.push("## Steps to Reproduce".to_string());
        lines.push(String::new());
        for (i, f) in findings.iter().enumerate() {
            lines.push(format!(
                "{}. {}",
                i + 1,
                if f.reproduction.is_empty() {
                    format!("Periksa {}", f.title)
                } else {
                    f.reproduction.clone()
                }
            ));
        }
        lines.push(String::new());
        lines.push("## Impact".to_string());
        lines.push(String::new());
        for f in findings {
            lines.push(format!("- **{}** ({}): {}", f.title, f.severity.as_str(), f.evidence));
        }
        lines.push(String::new());
        lines.push("## Remediation".to_string());
        lines.push(String::new());
        for f in findings {
            lines.push(format!("- {}", f.recommendation));
        }
        lines.push(String::new());
        lines.push("## Findings".to_string());
        lines.push(String::new());
        for f in findings {
            lines.push(format!("### {}", f.title));
            lines.push(String::new());
            lines.push(format!(
                "Severity: {} | Confidence: {}",
                f.severity.as_str(),
                f.confidence.as_str()
            ));
            lines.push(String::new());
            lines.push(format!("Evidence: {}", f.evidence));
            lines.push(String::new());
            lines.push(format!(
                "Reproduction: {}",
                if f.reproduction.is_empty() {
                    "-".to_string()
                } else {
                    f.reproduction.clone()
                }
            ));
            lines.push(String::new());
            lines.push(format!("Recommendation: {}", f.recommendation));
            lines.push(String::new());
        }
    }
    lines.join("\n")
}

/// Tugas Reporter — port `runReporterTask`: markdown LLM <50 karakter
/// → fallback lokal.
pub fn run_reporter_task(
    findings: &[Finding],
    target: &str,
    llm: &dyn LlmGenerate,
) -> ReportResult {
    let reporter = TEAM.iter().find(|a| a.id == AgentId::Reporter).unwrap();
    let outcome = llm.generate(&build_reporter_prompt(findings, target, reporter));
    match outcome {
        Ok(raw) => {
            let markdown = raw.trim().to_string();
            if markdown.len() < 50 {
                ReportResult {
                    markdown: build_report_locally(findings, target),
                    source: PlanSource::TemplateFallback,
                    fallback_reason: Some(
                        "Output Reporter terlalu pendek untuk menjadi laporan.".to_string(),
                    ),
                }
            } else {
                ReportResult {
                    markdown,
                    source: PlanSource::Llm,
                    fallback_reason: None,
                }
            }
        }
        Err(err) => ReportResult {
            markdown: build_report_locally(findings, target),
            source: PlanSource::TemplateFallback,
            fallback_reason: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::{NucleiFinding, OpenPort, Protocol, SqlmapFinding, SqlmapResult};
    use crate::llm::LlmError;

    fn agent_planner() -> &'static AgentDef {
        TEAM.iter().find(|a| a.id == AgentId::Planner).unwrap()
    }

    fn agent_analyst() -> &'static AgentDef {
        TEAM.iter().find(|a| a.id == AgentId::Analyst).unwrap()
    }

    fn agent_reporter() -> &'static AgentDef {
        TEAM.iter().find(|a| a.id == AgentId::Reporter).unwrap()
    }

    fn ok_llm(text: impl Into<String>) -> impl LlmGenerate {
        let text = text.into();
        move |_prompt: &str| Ok(text.clone())
    }

    fn failing_llm() -> impl LlmGenerate {
        move |_prompt: &str| Err(LlmError::other("Ollama mati"))
    }

    fn nmap_result(ports: Vec<OpenPort>) -> ToolResultInput {
        ToolResultInput {
            step_id: "s1".to_string(),
            tool: "nmap".to_string(),
            target: "127.0.0.1".to_string(),
            status: "done".to_string(),
            open_ports: ports,
            nuclei_findings: None,
            sqlmap_result: None,
            raw_output: None,
        }
    }

    fn port(port: u16, service: &str) -> OpenPort {
        OpenPort {
            port,
            protocol: Protocol::Tcp,
            state: "open".to_string(),
            service: service.to_string(),
        }
    }

    fn sample_finding(severity: Severity) -> Finding {
        Finding {
            title: format!("Temuan {}", severity.as_str()),
            severity,
            confidence: Confidence::Medium,
            evidence: "bukti".to_string(),
            reproduction: "nmap -p 22 127.0.0.1".to_string(),
            recommendation: "perbaiki".to_string(),
        }
    }

    // --- Planner prompt ---

    #[test]
    fn planner_prompt_carries_role_goal_and_json_only() {
        let p = build_planner_prompt("Pindai localhost", agent_planner());
        assert!(p.contains("Planner"));
        assert!(p.contains("Strategist"));
        assert!(p.contains("Memecah perintah Bos"));
        assert!(p.contains("Reply with JSON ONLY"));
        assert!(p.contains("Pindai localhost"));
        assert!(p.contains("\"tool\": \"nmap\""));
    }

    // --- parse_plan_json ---

    #[test]
    fn parse_plan_clean_json() {
        let raw = r#"{"target":"example.com","steps":[{"title":"Port scan","tool":"nmap","target":"example.com"},{"title":"Verifikasi","tool":"manual","target":"example.com"}]}"#;
        let plan = parse_plan_json(raw, "pindai example.com").unwrap();
        assert_eq!(plan.target, "example.com");
        assert_eq!(plan.steps.len(), 2);
        assert!(plan.steps[0].requires_approval);
        assert!(!plan.steps[1].requires_approval);
    }

    #[test]
    fn parse_plan_json_in_markdown_fence() {
        let raw = "Berikut rencananya:\n```json\n{\"target\":\"localhost\",\"steps\":[{\"title\":\"Scan\",\"tool\":\"nmap\",\"target\":\"localhost\"}]}\n```\nSelesai.";
        let plan = parse_plan_json(raw, "pindai localhost").unwrap();
        assert_eq!(plan.target, "localhost");
        assert_eq!(plan.steps.len(), 1);
    }

    #[test]
    fn parse_plan_forces_requires_approval() {
        let raw = r#"{"target":"localhost","steps":[{"title":"Scan","tool":"nmap","target":"localhost","requiresApproval":false}]}"#;
        let plan = parse_plan_json(raw, "pindai localhost").unwrap();
        assert!(plan.steps[0].requires_approval);
    }

    #[test]
    fn parse_plan_rejects_non_json() {
        assert!(parse_plan_json("tidak ada json di sini", "x").is_err());
        assert!(parse_plan_json("{bukan json", "x").is_err());
        assert!(parse_plan_json("", "x").is_err());
    }

    #[test]
    fn parse_plan_rejects_empty_steps() {
        let raw = r#"{"target":"localhost","steps":[]}"#;
        assert!(parse_plan_json(raw, "x").is_err());
    }

    #[test]
    fn parse_plan_unknown_tool_becomes_manual() {
        let raw = r#"{"target":"localhost","steps":[{"title":"?","tool":"masscan","target":"localhost"}]}"#;
        let plan = parse_plan_json(raw, "x").unwrap();
        assert_eq!(plan.steps[0].tool, ToolName::Manual);
        assert!(!plan.steps[0].requires_approval);
    }

    #[test]
    fn parse_plan_invalid_target_falls_back() {
        let raw = r#"{"target":"8.8.8.8","steps":[{"title":"Scan","tool":"nmap","target":"8.8.8.8"}]}"#;
        let plan = parse_plan_json(raw, "pindai localhost").unwrap();
        assert_eq!(plan.target, "localhost");
        assert_eq!(plan.steps[0].target, "localhost");
    }

    #[test]
    fn parse_plan_sqlmap_without_get_param_gets_default() {
        let raw = r#"{"target":"example.com","steps":[{"title":"SQLi","tool":"sqlmap","target":"http://example.com/search"}]}"#;
        let plan = parse_plan_json(raw, "x").unwrap();
        assert_eq!(plan.steps[0].target, "http://example.com/search?q=test");
    }

    #[test]
    fn parse_plan_sqlmap_with_param_keeps_url() {
        let raw = r#"{"target":"example.com","steps":[{"title":"SQLi","tool":"sqlmap","target":"http://example.com/item?id=1"}]}"#;
        let plan = parse_plan_json(raw, "x").unwrap();
        assert_eq!(plan.steps[0].target, "http://example.com/item?id=1");
    }

    #[test]
    fn parse_plan_nuclei_non_url_gets_default() {
        let raw = r#"{"target":"example.com","steps":[{"title":"Nuclei","tool":"nuclei","target":"example.com"}]}"#;
        let plan = parse_plan_json(raw, "x").unwrap();
        assert_eq!(plan.steps[0].target, "http://example.com");
    }

    #[test]
    fn parse_plan_caps_steps_at_eight() {
        let steps: Vec<String> = (0..12)
            .map(|i| format!("{{\"title\":\"s{i}\",\"tool\":\"manual\",\"target\":\"localhost\"}}"))
            .collect();
        let raw = format!("{{\"target\":\"localhost\",\"steps\":[{}]}}", steps.join(","));
        let plan = parse_plan_json(&raw, "x").unwrap();
        assert_eq!(plan.steps.len(), 8);
        assert_eq!(plan.steps[7].id, "s8");
    }

    #[test]
    fn parse_plan_title_truncated_to_200() {
        let long = "t".repeat(300);
        let raw = format!(
            r#"{{"target":"localhost","steps":[{{"title":"{long}","tool":"nmap","target":"localhost"}}]}}"#
        );
        let plan = parse_plan_json(&raw, "x").unwrap();
        assert_eq!(plan.steps[0].title.chars().count(), 200);
    }

    #[test]
    fn parse_plan_nuclei_templates_kept_and_truncated() {
        let long = "t".repeat(600);
        let raw = format!(
            r#"{{"target":"localhost","steps":[{{"title":"N","tool":"nuclei","target":"http://localhost","templates":"{long}"}}]}}"#
        );
        let plan = parse_plan_json(&raw, "x").unwrap();
        assert_eq!(plan.steps[0].templates.as_ref().unwrap().chars().count(), 500);
    }

    // --- run_planner_task ---

    #[test]
    fn run_planner_llm_source() {
        let raw = r#"{"target":"example.com","steps":[{"title":"Scan","tool":"nmap","target":"example.com"}]}"#;
        let res = run_planner_task("pindai example.com", &ok_llm(raw));
        assert_eq!(res.source, PlanSource::Llm);
        assert_eq!(res.plan.target, "example.com");
        assert!(res.fallback_reason.is_none());
    }

    #[test]
    fn run_planner_falls_back_when_llm_fails() {
        let res = run_planner_task("pindai localhost", &failing_llm());
        assert_eq!(res.source, PlanSource::TemplateFallback);
        assert_eq!(res.plan.target, "localhost");
        assert!(res.fallback_reason.unwrap().contains("Ollama mati"));
    }

    #[test]
    fn run_planner_falls_back_on_garbage_json() {
        let res = run_planner_task("pindai localhost", &ok_llm("bukan json"));
        assert_eq!(res.source, PlanSource::TemplateFallback);
        assert_eq!(res.plan.steps[0].tool, ToolName::Nmap);
    }

    // --- Analyst prompt + parse ---

    #[test]
    fn analyst_prompt_lists_tool_results() {
        let results = vec![nmap_result(vec![port(22, "ssh")])];
        let p = build_analyst_prompt(&results, agent_analyst());
        assert!(p.contains("22/tcp open ssh"));
        assert!(p.contains("Reply with JSON ONLY"));
        assert!(p.contains("Only OPEN ports"));
    }

    #[test]
    fn parse_analysis_valid() {
        let raw = r#"{"findings":[{"title":"SSH terbuka","severity":"medium","confidence":"low","evidence":"nmap: 22 open","reproduction":"nmap -p 22 x","recommendation":"batasi"}],"discarded":[{"title":"X","reason":"bukan temuan"}]}"#;
        let (f, d) = parse_analysis_json(raw).unwrap();
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].severity, Severity::Medium);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].reason, "bukan temuan");
    }

    #[test]
    fn parse_analysis_requires_title_and_evidence() {
        let raw = r#"{"findings":[{"title":"","severity":"high","confidence":"high","evidence":"ada"},{"title":"Ada judul","severity":"high","confidence":"high","evidence":""}]}"#;
        let (f, _) = parse_analysis_json(raw).unwrap();
        assert!(f.is_empty());
    }

    #[test]
    fn parse_analysis_defaults_invalid_severity_to_low() {
        let raw = r#"{"findings":[{"title":"T","severity":"super","confidence":"ultra","evidence":"E"}]}"#;
        let (f, _) = parse_analysis_json(raw).unwrap();
        assert_eq!(f[0].severity, Severity::Low);
        assert_eq!(f[0].confidence, Confidence::Low);
    }

    #[test]
    fn parse_analysis_rejects_non_json() {
        assert!(parse_analysis_json("bukan json").is_err());
    }

    // --- analyze_locally ---

    #[test]
    fn analyze_locally_all_port_rules() {
        let cases: &[(u16, &str, Severity)] = &[
            (21, "ftp", Severity::Medium),
            (23, "telnet", Severity::High),
            (22, "ssh", Severity::Medium),
            (80, "http", Severity::Info),
            (443, "https", Severity::Info),
            (3306, "mysql", Severity::High),
            (5432, "postgresql", Severity::High),
            (6379, "redis", Severity::High),
            (27017, "mongodb", Severity::High),
        ];
        for (port_no, svc, sev) in cases {
            let (f, _) = analyze_locally(&[nmap_result(vec![port(*port_no, svc)])]);
            assert_eq!(f.len(), 1, "port {port_no}");
            assert_eq!(f[0].severity, *sev, "port {port_no}");
            assert_eq!(f[0].confidence, Confidence::Low);
            assert!(f[0].title.contains(&format!(":{port_no}")));
        }
    }

    #[test]
    fn analyze_locally_unknown_port_is_info_generic() {
        let (f, _) = analyze_locally(&[nmap_result(vec![port(9999, "unknown")])]);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].severity, Severity::Info);
        assert!(f[0].title.starts_with("Port 9999/tcp"));
    }

    #[test]
    fn analyze_locally_skips_non_done_status() {
        let mut r = nmap_result(vec![port(22, "ssh")]);
        r.status = "failed".to_string();
        let (f, _) = analyze_locally(&[r]);
        assert!(f.is_empty());
    }

    #[test]
    fn analyze_locally_nuclei_medium_confidence() {
        let mut r = nmap_result(vec![]);
        r.tool = "nuclei".to_string();
        r.nuclei_findings = Some(vec![NucleiFinding {
            template_id: "http-technologies".to_string(),
            name: "Tech Detect".to_string(),
            severity: "info".to_string(),
            matched_at: "http://example.com".to_string(),
            host: "example.com".to_string(),
            description: Some("desc".to_string()),
        }]);
        let (f, _) = analyze_locally(&[r]);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].confidence, Confidence::Medium);
        assert_eq!(f[0].severity, Severity::Info);
        assert!(f[0].evidence.contains("desc"));
    }

    #[test]
    fn analyze_locally_sqlmap_vulnerable_high() {
        let mut r = nmap_result(vec![]);
        r.tool = "sqlmap".to_string();
        r.sqlmap_result = Some(SqlmapResult {
            vulnerable: true,
            findings: vec![SqlmapFinding {
                parameter: "id".to_string(),
                finding_type: "boolean-based blind".to_string(),
                title: "MySQL boolean-based blind".to_string(),
            }],
        });
        let (f, d) = analyze_locally(&[r]);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].severity, Severity::High);
        assert_eq!(f[0].confidence, Confidence::Medium);
        assert!(d.is_empty());
    }

    #[test]
    fn analyze_locally_sqlmap_clean_discarded() {
        let mut r = nmap_result(vec![]);
        r.tool = "sqlmap".to_string();
        r.sqlmap_result = Some(SqlmapResult {
            vulnerable: false,
            findings: vec![],
        });
        let (f, d) = analyze_locally(&[r]);
        assert!(f.is_empty());
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].title, "SQL injection pada 127.0.0.1");
    }

    #[test]
    fn run_analyst_llm_source() {
        let raw = r#"{"findings":[],"discarded":[]}"#;
        let res = run_analyst_task(&[nmap_result(vec![])], &ok_llm(raw));
        assert_eq!(res.source, PlanSource::Llm);
    }

    #[test]
    fn run_analyst_falls_back_to_local_rules() {
        let res = run_analyst_task(&[nmap_result(vec![port(3306, "mysql")])], &failing_llm());
        assert_eq!(res.source, PlanSource::TemplateFallback);
        assert_eq!(res.findings.len(), 1);
        assert_eq!(res.findings[0].severity, Severity::High);
    }

    // --- Reporter ---

    #[test]
    fn reporter_prompt_lists_findings() {
        let p = build_reporter_prompt(&[sample_finding(Severity::High)], "example.com", agent_reporter());
        assert!(p.contains("Target: example.com"));
        assert!(p.contains("[high/medium]"));
        assert!(p.contains("HackerOne"));
    }

    #[test]
    fn report_locally_with_findings_structure() {
        let md = build_report_locally(
            &[sample_finding(Severity::High), sample_finding(Severity::Low)],
            "example.com",
        );
        assert!(md.starts_with("# Laporan Bug Bounty — example.com"));
        assert!(md.contains("**Status:** DRAF"));
        assert!(md.contains("## Summary"));
        assert!(md.contains("## Severity"));
        assert!(md.contains("## Steps to Reproduce"));
        assert!(md.contains("## Impact"));
        assert!(md.contains("## Remediation"));
        assert!(md.contains("## Findings"));
        // Quirk TS: top = pertama setelah sort leksikografis
        // ("high" < "low") → high.
        assert!(md.contains("Overall: **high**"));
        assert!(md.contains("1. nmap -p 22 127.0.0.1"));
    }

    #[test]
    fn report_locally_top_severity_sort_quirk() {
        // "low" < "medium" secara leksikografis → top = low.
        let md = build_report_locally(
            &[sample_finding(Severity::Medium), sample_finding(Severity::Low)],
            "example.com",
        );
        assert!(md.contains("Overall: **low**"));
    }

    #[test]
    fn report_locally_no_findings() {
        let md = build_report_locally(&[], "example.com");
        assert!(md.contains("tidak menemukan port terbuka"));
        assert!(!md.contains("## Severity"));
    }

    #[test]
    fn run_reporter_llm_source() {
        let long = "x".repeat(100);
        let res = run_reporter_task(&[], "example.com", &ok_llm(&long));
        assert_eq!(res.source, PlanSource::Llm);
        assert_eq!(res.markdown.len(), 100);
    }

    #[test]
    fn run_reporter_short_markdown_falls_back() {
        let res = run_reporter_task(&[], "example.com", &ok_llm("pendek"));
        assert_eq!(res.source, PlanSource::TemplateFallback);
        assert!(res.markdown.starts_with("# Laporan Bug Bounty"));
        assert!(res
            .fallback_reason
            .unwrap()
            .contains("terlalu pendek"));
    }

    #[test]
    fn run_reporter_falls_back_when_llm_fails() {
        let res = run_reporter_task(&[sample_finding(Severity::High)], "example.com", &failing_llm());
        assert_eq!(res.source, PlanSource::TemplateFallback);
        assert!(res.markdown.contains("## Findings"));
    }
}
