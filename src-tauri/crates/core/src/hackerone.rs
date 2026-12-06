//! Integrasi HackerOne — port setia `electron/integrations/hackerone.ts`
//! + `electron/hackeroneReportsStore.ts`.
//!
//! API yang dipakai (Hacker API v1):
//! - POST /v1/hackers/reports (kirim laporan, Basic base64 user:token)
//! - POST /v1/hackers/report_intents + POST .../attachments (lampiran)
//! - GET /v1/hackers/me/reports (impor laporan, paginasi JSON:API)
//!
//! Kredensial TIDAK PERNAH ditulis ke log; disimpan terenkripsi di
//! KeyVault sebagai JSON {"username","token"}.
//!
//! Perbedaan yang didokumentasikan vs TS:
//! - Semua fungsi HTTP menerima `base_url: &str` eksplisit (string
//!   kosong → `HACKERONE_API_BASE_URL`); test TIDAK PERNAH memanggil
//!   api.hackerone.com.
//! - Timeout tetap (60 dtk submit/intent, 120 dtk upload, 30 dtk
//!   per halaman impor) — tidak ada parameter timeout seperti di TS.
//! - Error dibawa sebagai `ToolError` (kode + params), bukan
//!   `HackerOneError`; kode sama persis dengan katalog errors.ts.
//! - Multipart `files[]` dibangun manual (boundary + bagian bytes)
//!   dan dikirim via ureq — tanpa crate multipart tambahan.
//! - Panjang string dihitung per karakter Unicode (TS per UTF-16
//!   unit); sama untuk ASCII.
//! - `list_my_reports` berhenti bila `links.next` sama dengan URL
//!   halaman saat ini (pengaman loop tak berujung; TS tidak punya).

use crate::stores::write_file_0600;
use crate::tools::ToolError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const HACKERONE_API_BASE_URL: &str = "https://api.hackerone.com";
pub const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_ATTACHMENTS: usize = 5;
pub const IMPORT_PAGE_SIZE: u32 = 25;
pub const MAX_IMPORT_PAGES: usize = 4;

const SUBMIT_TIMEOUT: Duration = Duration::from_secs(60);
const INTENT_TIMEOUT: Duration = Duration::from_secs(60);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const IMPORT_TIMEOUT: Duration = Duration::from_secs(30);

/// State laporan resmi HackerOne (8) + 'unknown'.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HackerOneReportState {
    #[serde(rename = "new")]
    New,
    #[serde(rename = "triaged")]
    Triaged,
    #[serde(rename = "needs-more-info")]
    NeedsMoreInfo,
    #[serde(rename = "resolved")]
    Resolved,
    #[serde(rename = "not-applicable")]
    NotApplicable,
    #[serde(rename = "informative")]
    Informative,
    #[serde(rename = "duplicate")]
    Duplicate,
    #[serde(rename = "spam")]
    Spam,
    #[serde(rename = "unknown")]
    Unknown,
}

/// Severity laporan HackerOne.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HackerOneSeverity {
    None,
    Low,
    Medium,
    High,
    Critical,
}

impl HackerOneSeverity {
    pub fn as_str(self) -> &'static str {
        match self {
            HackerOneSeverity::None => "none",
            HackerOneSeverity::Low => "low",
            HackerOneSeverity::Medium => "medium",
            HackerOneSeverity::High => "high",
            HackerOneSeverity::Critical => "critical",
        }
    }

    pub fn from_str(s: &str) -> HackerOneSeverity {
        match s {
            "low" => HackerOneSeverity::Low,
            "medium" => HackerOneSeverity::Medium,
            "high" => HackerOneSeverity::High,
            "critical" => HackerOneSeverity::Critical,
            _ => HackerOneSeverity::None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HackerOneCredentials {
    pub username: String,
    pub token: String,
}

/// Referensi lampiran yang sudah diunggah (untuk `attachment_ids`
/// + `{F<id>}` di markdown).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentRef {
    pub id: String,
    #[serde(rename = "fileName")]
    pub file_name: String,
}

/// Input kirim laporan — port `HackerOneReportInput` di TS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HackerOneReportInput {
    pub team_handle: String,
    pub title: String,
    pub vulnerability_information: String,
    pub impact: Option<String>,
    pub severity_rating: Option<String>,
    pub attachment_refs: Vec<AttachmentRef>,
}

impl HackerOneReportInput {
    pub fn new(
        team_handle: impl Into<String>,
        title: impl Into<String>,
        vulnerability_information: impl Into<String>,
    ) -> Self {
        HackerOneReportInput {
            team_handle: team_handle.into(),
            title: title.into(),
            vulnerability_information: vulnerability_information.into(),
            impact: None,
            severity_rating: None,
            attachment_refs: vec![],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HackerOneSubmitResult {
    pub report_id: String,
    pub url: String,
}

/// Satu lampiran yang gagal diunggah.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentFailure {
    pub file_name: String,
    pub error: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HackerOneSubmitWithAttachmentsResult {
    pub report_id: String,
    pub url: String,
    pub attachment_ids: Vec<String>,
    pub failed_attachments: Vec<AttachmentFailure>,
    pub attachments_skipped: bool,
}

/// Satu file lampiran.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentFile {
    pub file_name: String,
    pub content_type: Option<String>,
    pub data: Vec<u8>,
}

/// Laporan yang diimpor — field persis TS (`ImportedReport`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedReport {
    pub id: String,
    pub title: String,
    pub state: HackerOneReportState,
    pub severity_rating: HackerOneSeverity,
    pub team_handle: Option<String>,
    pub created_at: String,
    pub triaged_at: Option<String>,
    pub closed_at: Option<String>,
    pub total_awarded_amount: Option<f64>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HackerOneReportsPage {
    pub reports: Vec<ImportedReport>,
    pub next_url: Option<String>,
}

/// File `<userData>/hackerone-reports.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HackerOneReportsFile {
    pub imported_at: Option<i64>,
    pub reports: Vec<ImportedReport>,
}

pub const HACKERONE_REPORTS_FILENAME: &str = "hackerone-reports.json";

pub fn hackerone_reports_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join(HACKERONE_REPORTS_FILENAME)
}

// ---------------------------------------------------------------------------
// Util internal
// ---------------------------------------------------------------------------

fn normalize_base_url(base_url: &str) -> String {
    let base = if base_url.trim().is_empty() {
        HACKERONE_API_BASE_URL
    } else {
        base_url.trim()
    };
    base.trim_end_matches('/').to_string()
}

fn basic_auth(creds: &HackerOneCredentials) -> String {
    format!(
        "Basic {}",
        base64_encode(format!("{}:{}", creds.username, creds.token).as_bytes())
    )
}

/// Encoder Base64 standar (RFC 4648) — ditulis manual supaya tidak
/// menambah crate hanya untuk satu header Authorization.
fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18 & 63) as usize] as char);
        out.push(TABLE[(n >> 12 & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6 & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn trunc200(s: &str) -> String {
    s.chars().take(200).collect()
}

fn agent_with_timeout(timeout: Duration) -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build();
    ureq::Agent::new_with_config(config)
}

/// Detail error dari body JSON:API (`errors[0].detail` atau `message`).
fn h1_detail(data: &serde_json::Value) -> String {
    data.get("errors")
        .and_then(|e| e.as_array())
        .and_then(|a| a.first())
        .and_then(|e| e.get("detail"))
        .and_then(|d| d.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            data.get("message")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_default()
}

/// Terjemahan status HTTP gagal untuk intent/upload/import
/// (port `throwForH1Error` di TS).
fn throw_for_h1_error(status: u16, data: &serde_json::Value, action: &'static str) -> ToolError {
    if status == 401 || status == 403 {
        return ToolError::new("h1.badCredentials").with_param("status", status.to_string());
    }
    if status == 404 {
        return ToolError::with("h1.notFound", "action", action)
            .with_param("status", status.to_string());
    }
    if status == 422 {
        let detail = h1_detail(data);
        return ToolError::with("h1.rejected422", "action", action).with_param(
            "detail",
            if detail.is_empty() {
                ".".to_string()
            } else {
                format!(": {detail}")
            },
        );
    }
    ToolError::with("h1.httpError", "action", action).with_param("status", status.to_string())
}

fn parse_json_or_null(text: &str) -> serde_json::Value {
    if text.trim().is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_str(text).unwrap_or(serde_json::Value::Null)
    }
}

// ---------------------------------------------------------------------------
// Kredensial
// ---------------------------------------------------------------------------

/// Parse kredensial tersimpan (JSON dari KeyVault).
pub fn parse_hackerone_credentials(
    stored: Option<&str>,
) -> Result<HackerOneCredentials, ToolError> {
    let raw = match stored {
        Some(s) if !s.is_empty() => s,
        _ => return Err(ToolError::new("h1.missingCreds")),
    };
    let parsed: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| ToolError::new("h1.corruptCreds"))?;
    let obj = parsed.as_object().cloned().unwrap_or_default();
    let username = obj
        .get("username")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let token = obj
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if username.is_empty() || token.is_empty() {
        return Err(ToolError::new("h1.incompleteCreds"));
    }
    Ok(HackerOneCredentials { username, token })
}

pub fn serialize_hackerone_credentials(creds: &HackerOneCredentials) -> String {
    // Urutan kunci dipertahankan {"username","token"} seperti TS
    // (serde_json::Value mengurutkan kunci secara alfabetis).
    let username =
        serde_json::to_string(creds.username.trim()).unwrap_or_else(|_| "\"\"".to_string());
    let token = serde_json::to_string(creds.token.trim()).unwrap_or_else(|_| "\"\"".to_string());
    format!("{{\"username\":{username},\"token\":{token}}}")
}

// ---------------------------------------------------------------------------
// Kirim laporan
// ---------------------------------------------------------------------------

/// Kirim laporan ke HackerOne (POST /v1/hackers/reports).
pub fn submit_to_hackerone(
    creds: &HackerOneCredentials,
    input: &HackerOneReportInput,
    base_url: &str,
) -> Result<HackerOneSubmitResult, ToolError> {
    let team_handle = input.team_handle.trim();
    if team_handle.is_empty() || team_handle.chars().count() > 100 {
        return Err(ToolError::new("h1.invalidTeamHandle"));
    }
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 500 {
        return Err(ToolError::new("h1.invalidTitle"));
    }
    let vulnerability_information = input.vulnerability_information.trim();
    if vulnerability_information.chars().count() < 50 {
        return Err(ToolError::new("h1.contentTooShort"));
    }

    let base = normalize_base_url(base_url);
    let refs: Vec<&AttachmentRef> = input
        .attachment_refs
        .iter()
        .filter(|r| !r.id.trim().is_empty() && !r.file_name.trim().is_empty())
        .collect();
    let vuln_with_refs = if refs.is_empty() {
        vulnerability_information.to_string()
    } else {
        let lines: Vec<String> = refs
            .iter()
            .map(|r| format!("{{F{}}} {}", r.id.trim(), r.file_name.trim()))
            .collect();
        format!(
            "{vulnerability_information}\n\n## Lampiran\n{}",
            lines.join("\n")
        )
    };
    let impact_text = {
        let t = input.impact.as_deref().unwrap_or("").trim();
        if t.is_empty() {
            "Lihat bagian Impact pada laporan.".to_string()
        } else {
            t.to_string()
        }
    };
    let severity_text = input
        .severity_rating
        .clone()
        .unwrap_or_else(|| "medium".to_string());
    let body = serde_json::json!({
        "data": {
            "type": "report",
            "attributes": {
                "team_handle": team_handle,
                "title": title,
                "vulnerability_information": vuln_with_refs,
                "impact": impact_text,
                "severity_rating": severity_text,
            }
        }
    });
    // attachment_ids hanya dikirim bila ada refs (seperti TS).
    let mut body = body;
    if !refs.is_empty() {
        let ids: Vec<&str> = refs.iter().map(|r| r.id.trim()).collect();
        if let Some(attrs) = body
            .get_mut("data")
            .and_then(|d| d.get_mut("attributes"))
            .and_then(|a| a.as_object_mut())
        {
            attrs.insert("attachment_ids".to_string(), serde_json::json!(ids));
        }
    }
    let body_str = serde_json::to_string(&body)
        .map_err(|e| ToolError::with_detail("h1.unreachable", &e.to_string()))?;

    let agent = agent_with_timeout(SUBMIT_TIMEOUT);
    let mut resp = match agent
        .post(format!("{base}/v1/hackers/reports"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("Authorization", &basic_auth(creds))
        .send(body_str)
    {
        Ok(r) => r,
        Err(ureq::Error::Timeout(_)) => {
            return Err(ToolError::with("h1.timeout", "seconds", "60"));
        }
        Err(e) => {
            return Err(ToolError::with(
                "h1.unreachable",
                "detail",
                trunc200(&e.to_string()),
            ));
        }
    };
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    let data = parse_json_or_null(&text);
    if !(200..300).contains(&status) {
        if status == 401 || status == 403 {
            return Err(
                ToolError::new("h1.badCredentials").with_param("status", status.to_string())
            );
        }
        if status == 422 {
            let detail = h1_detail(&data);
            if detail.is_empty() {
                return Err(ToolError::new("h1.submitRejected422Hint")
                    .with_param("status", status.to_string()));
            }
            return Err(
                ToolError::with("h1.submitRejected422", "detail", format!(": {detail}"))
                    .with_param("status", status.to_string()),
            );
        }
        return Err(
            ToolError::with("h1.httpStatus", "status", status.to_string()).with_param("detail", {
                let t = text.chars().take(200).collect::<String>();
                if t.is_empty() {
                    String::new()
                } else {
                    format!(": {t}")
                }
            }),
        );
    }
    let id = data
        .get("data")
        .and_then(|d| d.get("id"))
        .map(|v| match v {
            serde_json::Value::String(s) => s.trim().to_string(),
            other => other.to_string(),
        })
        .filter(|s| !s.is_empty());
    match id {
        Some(report_id) => Ok(HackerOneSubmitResult {
            report_id: report_id.clone(),
            url: format!("https://hackerone.com/reports/{report_id}"),
        }),
        None => Err(ToolError::new("h1.noReportId")),
    }
}

// ---------------------------------------------------------------------------
// Lampiran
// ---------------------------------------------------------------------------

/// Validasi lampiran sebelum upload apa pun (nama, ukuran, jumlah).
pub fn validate_attachment_files(files: &[AttachmentFile]) -> Result<(), ToolError> {
    if files.is_empty() {
        return Err(ToolError::new("h1.noAttachments"));
    }
    if files.len() > MAX_ATTACHMENTS {
        return Err(ToolError::with(
            "h1.tooManyAttachmentsChosen",
            "max",
            MAX_ATTACHMENTS.to_string(),
        )
        .with_param("count", files.len().to_string()));
    }
    for f in files {
        let name = f.file_name.trim();
        if name.is_empty() || name.contains('/') || name.contains('\\') {
            return Err(ToolError::with(
                "h1.invalidAttachmentName",
                "name",
                f.file_name.clone(),
            ));
        }
        if f.data.is_empty() {
            return Err(ToolError::with("h1.emptyAttachment", "name", name));
        }
        if f.data.len() > MAX_ATTACHMENT_BYTES {
            return Err(
                ToolError::with("h1.attachmentTooLargeDetailed", "name", name)
                    .with_param("size", format!("{:.1}", f.data.len() as f64 / 1_048_576.0))
                    .with_param("max", (MAX_ATTACHMENT_BYTES / 1_048_576).to_string()),
            );
        }
    }
    Ok(())
}

/// Buat report intent (kendaraan upload lampiran).
pub fn create_report_intent(
    creds: &HackerOneCredentials,
    team_handle: &str,
    description: &str,
    base_url: &str,
) -> Result<String, ToolError> {
    let base = normalize_base_url(base_url);
    let body = serde_json::json!({
        "data": {
            "type": "report-intent",
            "attributes": {
                "team_handle": team_handle.trim(),
                "description": description
            }
        }
    });
    let body_str = serde_json::to_string(&body)
        .map_err(|e| ToolError::with("h1.intentFailed", "detail", e.to_string()))?;
    let agent = agent_with_timeout(INTENT_TIMEOUT);
    let mut resp = match agent
        .post(format!("{base}/v1/hackers/report_intents"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("Authorization", &basic_auth(creds))
        .send(body_str)
    {
        Ok(r) => r,
        Err(e) => {
            return Err(ToolError::with(
                "h1.intentFailed",
                "detail",
                trunc200(&e.to_string()),
            ));
        }
    };
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    let data = parse_json_or_null(&text);
    if !(200..300).contains(&status) {
        return Err(throw_for_h1_error(status, &data, "intent"));
    }
    let id = data
        .get("data")
        .and_then(|d| d.get("id"))
        .map(|v| match v {
            serde_json::Value::String(s) => s.trim().to_string(),
            other => other.to_string(),
        })
        .filter(|s| !s.is_empty());
    match id {
        Some(id) => Ok(id),
        None => Err(ToolError::new("h1.noIntentId")),
    }
}

/// Bangun body multipart/form-data manual untuk `files[]`.
fn build_multipart_body(files: &[AttachmentFile], boundary: &str) -> Vec<u8> {
    let mut body: Vec<u8> = Vec::new();
    for f in files {
        let safe_name: String = f
            .file_name
            .trim()
            .chars()
            .filter(|c| *c != '"' && *c != '\r' && *c != '\n')
            .collect();
        let content_type = f
            .content_type
            .as_deref()
            .unwrap_or("application/octet-stream");
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!(
                "Content-Disposition: form-data; name=\"files[]\"; filename=\"{safe_name}\"\r\nContent-Type: {content_type}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(&f.data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

/// Unggah lampiran ke intent (multipart `files[]`, satu request).
pub fn upload_intent_attachments(
    creds: &HackerOneCredentials,
    intent_id: &str,
    files: &[AttachmentFile],
    base_url: &str,
) -> Result<Vec<AttachmentRef>, ToolError> {
    validate_attachment_files(files)?;
    let base = normalize_base_url(base_url);
    let boundary = format!(
        "----BountySwarm-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let body = build_multipart_body(files, &boundary);
    let content_type = format!("multipart/form-data; boundary={boundary}");
    let agent = agent_with_timeout(UPLOAD_TIMEOUT);
    let mut resp = match agent
        .post(format!(
            "{base}/v1/hackers/report_intents/{}/attachments",
            url_encode(intent_id)
        ))
        .header("Accept", "application/json")
        .header("Authorization", &basic_auth(creds))
        .header("Content-Type", &content_type)
        .send(body)
    {
        Ok(r) => r,
        Err(ureq::Error::Timeout(_)) => {
            return Err(ToolError::with("h1.uploadTimeout", "seconds", "120"));
        }
        Err(e) => {
            return Err(ToolError::with(
                "h1.uploadFailed",
                "detail",
                trunc200(&e.to_string()),
            ));
        }
    };
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    let data = parse_json_or_null(&text);
    if !(200..300).contains(&status) {
        return Err(throw_for_h1_error(status, &data, "upload"));
    }
    let raw = data.get("data");
    let items: Vec<&serde_json::Value> = match raw {
        Some(serde_json::Value::Array(a)) => a.iter().collect(),
        Some(v) if !v.is_null() => vec![v],
        _ => vec![],
    };
    let ids: Vec<String> = items
        .iter()
        .filter_map(|it| {
            it.get("id").map(|v| match v {
                serde_json::Value::String(s) => s.trim().to_string(),
                other => other.to_string(),
            })
        })
        .filter(|s| !s.is_empty())
        .collect();
    if ids.is_empty() {
        return Err(ToolError::new("h1.noAttachmentIds"));
    }
    Ok(ids
        .into_iter()
        .enumerate()
        .map(|(i, id)| AttachmentRef {
            id,
            file_name: files
                .get(i)
                .map(|f| f.file_name.trim().to_string())
                .unwrap_or_else(|| format!("lampiran-{}", i + 1)),
        })
        .collect())
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Kirim laporan beserta lampiran: intent → upload → create report.
/// Bila pembuatan intent gagal, laporan tetap dikirim tanpa lampiran
/// (`attachments_skipped: true`).
pub fn submit_to_hackerone_with_attachments(
    creds: &HackerOneCredentials,
    input: &HackerOneReportInput,
    files: &[AttachmentFile],
    base_url: &str,
) -> Result<HackerOneSubmitWithAttachmentsResult, ToolError> {
    if files.is_empty() {
        let base = submit_to_hackerone(creds, input, base_url)?;
        return Ok(HackerOneSubmitWithAttachmentsResult {
            report_id: base.report_id,
            url: base.url,
            attachment_ids: vec![],
            failed_attachments: vec![],
            attachments_skipped: false,
        });
    }
    validate_attachment_files(files)?;
    let mut refs: Vec<AttachmentRef> = Vec::new();
    let mut skipped = false;
    let mut failed: Vec<AttachmentFailure> = Vec::new();
    match create_report_intent(
        creds,
        &input.team_handle,
        &input.vulnerability_information,
        base_url,
    ) {
        Ok(intent_id) => match upload_intent_attachments(creds, &intent_id, files, base_url) {
            Ok(uploaded) => {
                if uploaded.len() < files.len() {
                    failed = files[uploaded.len()..]
                        .iter()
                        .map(|f| AttachmentFailure {
                            file_name: f.file_name.trim().to_string(),
                            error: "HackerOne tidak mengembalikan ID untuk file ini.".to_string(),
                        })
                        .collect();
                }
                refs = uploaded;
            }
            Err(e) => {
                failed = files
                    .iter()
                    .map(|f| AttachmentFailure {
                        file_name: f.file_name.trim().to_string(),
                        error: e.to_string(),
                    })
                    .collect();
                refs = vec![];
            }
        },
        Err(e) => {
            skipped = true;
            failed = files
                .iter()
                .map(|f| AttachmentFailure {
                    file_name: f.file_name.trim().to_string(),
                    error: e.to_string(),
                })
                .collect();
        }
    }
    let mut with_refs = input.clone();
    with_refs.attachment_refs = refs.clone();
    let base = submit_to_hackerone(creds, &with_refs, base_url)?;
    Ok(HackerOneSubmitWithAttachmentsResult {
        report_id: base.report_id,
        url: base.url,
        attachment_ids: refs.iter().map(|r| r.id.clone()).collect(),
        failed_attachments: failed,
        attachments_skipped: skipped,
    })
}

// ---------------------------------------------------------------------------
// Impor laporan
// ---------------------------------------------------------------------------

fn as_string(value: &serde_json::Value) -> Option<String> {
    match value.as_str() {
        Some(s) if !s.trim().is_empty() => Some(s.to_string()),
        _ => None,
    }
}

fn rel_handle(rel: &serde_json::Value) -> Option<String> {
    rel.get("data")
        .and_then(|d| d.get("attributes"))
        .and_then(|a| a.get("handle"))
        .and_then(as_string)
}

fn parse_imported_report(item: &serde_json::Value) -> Option<ImportedReport> {
    let obj = item.as_object()?;
    let id = match obj.get("id") {
        Some(serde_json::Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            t.to_string()
        }
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => return None,
    };
    // Bentuk JSON:API (dari HackerOne) memakai `attributes` +
    // `relationships`; bentuk FLAT (hasil `save_hackerone_reports`
    // sendiri) memakai field langsung. Keduanya diterima — TS murni
    // hanya membaca `attributes`, sehingga file simpanan flat
    // kehilangan semua field saat dimuat ulang; core memperbaiki itu.
    let attrs_owned;
    let attrs: &serde_json::Map<String, serde_json::Value> =
        match obj.get("attributes").and_then(|a| a.as_object()) {
            Some(a) => a,
            None => {
                attrs_owned = obj.clone();
                &attrs_owned
            }
        };
    let get =
        |keys: &[&str]| -> Option<&serde_json::Value> { keys.iter().find_map(|k| attrs.get(*k)) };
    let rels = obj
        .get("relationships")
        .and_then(|r| r.as_object())
        .cloned()
        .unwrap_or_default();
    let raw_state = get(&["state"]).and_then(as_string);
    let state = match raw_state.as_deref() {
        Some("new") => HackerOneReportState::New,
        Some("triaged") => HackerOneReportState::Triaged,
        Some("needs-more-info") => HackerOneReportState::NeedsMoreInfo,
        Some("resolved") => HackerOneReportState::Resolved,
        Some("not-applicable") => HackerOneReportState::NotApplicable,
        Some("informative") => HackerOneReportState::Informative,
        Some("duplicate") => HackerOneReportState::Duplicate,
        Some("spam") => HackerOneReportState::Spam,
        _ => HackerOneReportState::Unknown,
    };
    let raw_severity = get(&["severity_rating", "severityRating"]).and_then(as_string);
    let severity_rating = raw_severity
        .as_deref()
        .map(HackerOneSeverity::from_str)
        .unwrap_or(HackerOneSeverity::None);
    let raw_url = get(&["url"]).and_then(as_string);
    let url = match raw_url {
        Some(u) if u.starts_with("https://hackerone.com/") => u,
        _ => format!("https://hackerone.com/reports/{id}"),
    };
    let team_handle = rels
        .get("team")
        .and_then(rel_handle)
        .or_else(|| rels.get("program").and_then(rel_handle))
        .or_else(|| get(&["team_handle", "teamHandle"]).and_then(as_string));
    let created_at = get(&["created_at", "createdAt"])
        .and_then(as_string)
        .or_else(|| get(&["submitted_at", "submittedAt"]).and_then(as_string))
        .unwrap_or_default();
    Some(ImportedReport {
        id,
        title: get(&["title"])
            .and_then(as_string)
            .unwrap_or_else(|| "(tanpa judul)".to_string()),
        state,
        severity_rating,
        team_handle,
        created_at,
        triaged_at: get(&["triaged_at", "triagedAt"]).and_then(as_string),
        closed_at: get(&["closed_at", "closedAt"]).and_then(as_string),
        total_awarded_amount: get(&["total_awarded_amount", "totalAwardedAmount"])
            .and_then(|v| v.as_f64()),
        url,
    })
}

/// Parse satu halaman respons GET /v1/hackers/me/reports (murni).
pub fn parse_my_reports_page(json: &serde_json::Value) -> Result<HackerOneReportsPage, ToolError> {
    let obj = match json.as_object() {
        Some(o) => o,
        None => return Err(ToolError::new("h1.invalidResponse")),
    };
    let data = match obj.get("data").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return Err(ToolError::new("h1.invalidResponseList")),
    };
    let reports: Vec<ImportedReport> = data.iter().filter_map(parse_imported_report).collect();
    let next_url = obj
        .get("links")
        .and_then(|l| l.get("next"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string());
    Ok(HackerOneReportsPage { reports, next_url })
}

/// Validasi daftar laporan impor (untuk file simpanan).
pub fn validate_imported_reports(
    input: &serde_json::Value,
) -> Result<Vec<ImportedReport>, ToolError> {
    let arr = match input.as_array() {
        Some(a) => a,
        None => return Err(ToolError::new("h1reports.invalid")),
    };
    if arr.len() > (IMPORT_PAGE_SIZE as usize) * MAX_IMPORT_PAGES {
        return Err(ToolError::with(
            "h1reports.tooMany",
            "max",
            ((IMPORT_PAGE_SIZE as usize) * MAX_IMPORT_PAGES).to_string(),
        ));
    }
    let mut out = Vec::new();
    for (i, item) in arr.iter().enumerate() {
        match parse_imported_report(item) {
            Some(r) => out.push(r),
            None => {
                return Err(ToolError::with(
                    "h1reports.invalidEntry",
                    "index",
                    (i + 1).to_string(),
                ));
            }
        }
    }
    Ok(out)
}

/// Ambil semua laporan dari HackerOne (ikuti `links.next`,
/// maks 4 halaman). Dedupe first-wins, urut `createdAt` desc.
pub fn list_my_reports(
    creds: &HackerOneCredentials,
    base_url: &str,
) -> Result<Vec<ImportedReport>, ToolError> {
    let base = normalize_base_url(base_url);
    let mut url: Option<String> = Some(format!(
        "{base}/v1/hackers/me/reports?page[number]=1&page[size]={IMPORT_PAGE_SIZE}"
    ));
    let mut by_id: HashSet<String> = HashSet::new();
    let mut collected: Vec<ImportedReport> = Vec::new();
    let mut pages = 0usize;
    while let Some(current) = url.take() {
        if pages >= MAX_IMPORT_PAGES {
            break;
        }
        pages += 1;
        let agent = agent_with_timeout(IMPORT_TIMEOUT);
        let mut resp = match agent
            .get(&current)
            .header("Accept", "application/json")
            .header("Authorization", &basic_auth(creds))
            .call()
        {
            Ok(r) => r,
            Err(ureq::Error::Timeout(_)) => {
                return Err(ToolError::with("h1.timeout", "seconds", "30"));
            }
            Err(e) => {
                return Err(ToolError::with(
                    "h1.unreachable",
                    "detail",
                    trunc200(&e.to_string()),
                ));
            }
        };
        let status = resp.status().as_u16();
        let text = resp.body_mut().read_to_string().unwrap_or_default();
        let data = parse_json_or_null(&text);
        if !(200..300).contains(&status) {
            return Err(throw_for_h1_error(status, &data, "import"));
        }
        let page = parse_my_reports_page(&data)?;
        for r in page.reports {
            if by_id.insert(r.id.clone()) {
                collected.push(r);
            }
        }
        let next = page.next_url;
        // Pengaman: next yang sama dengan URL saat ini → berhenti.
        url = match next {
            Some(n) if n != current => Some(n),
            _ => None,
        };
    }
    collected.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(collected)
}

// ---------------------------------------------------------------------------
// File laporan impor
// ---------------------------------------------------------------------------

/// Muat laporan impor. File hilang → `{importedAt: null, reports: []}`;
/// JSON rusak → `h1reports.invalidJson`.
pub fn load_hackerone_reports(user_data_dir: &Path) -> Result<HackerOneReportsFile, ToolError> {
    let raw = match fs::read_to_string(hackerone_reports_path(user_data_dir)) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(HackerOneReportsFile {
                imported_at: None,
                reports: vec![],
            });
        }
        Err(e) => {
            return Err(ToolError::with(
                "h1reports.unreadable",
                "detail",
                e.to_string(),
            ));
        }
    };
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| ToolError::new("h1reports.invalidJson"))?;
    let obj = parsed.as_object().cloned().unwrap_or_default();
    let imported_at = obj.get("importedAt").and_then(|v| v.as_i64());
    let reports =
        validate_imported_reports(obj.get("reports").unwrap_or(&serde_json::Value::Null))?;
    Ok(HackerOneReportsFile {
        imported_at,
        reports,
    })
}

/// Simpan laporan impor (file 0600). `importedAt` hilang →
/// `Date.now()` saat ini. Mengembalikan file yang tersimpan.
pub fn save_hackerone_reports(
    user_data_dir: &Path,
    input: &serde_json::Value,
) -> Result<HackerOneReportsFile, ToolError> {
    let obj = input.as_object().cloned().unwrap_or_default();
    let imported_at = match obj.get("importedAt").and_then(|v| v.as_i64()) {
        Some(n) => Some(n),
        None => Some(chrono::Utc::now().timestamp_millis()),
    };
    let reports =
        validate_imported_reports(obj.get("reports").unwrap_or(&serde_json::Value::Null))?;
    let file = HackerOneReportsFile {
        imported_at,
        reports,
    };
    let contents = serde_json::to_string_pretty(&file)
        .map_err(|_| ToolError::new("h1reports.invalidJson"))?
        + "\n";
    write_file_0600(&hackerone_reports_path(user_data_dir), &contents)
        .map_err(|e| ToolError::with("h1reports.unreadable", "detail", e.to_string()))?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::serve_once;
    use serde_json::json;
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::Receiver;
    use std::time::Duration;

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn tmpdir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("bountyswarm-t8-h1-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn creds() -> HackerOneCredentials {
        HackerOneCredentials {
            username: "api-user".to_string(),
            token: "token-rahasia".to_string(),
        }
    }

    fn long_vuln() -> String {
        "Penjelasan kerentanan yang cukup panjang, lebih dari lima puluh karakter, untuk lolos validasi.".to_string()
    }

    fn input() -> HackerOneReportInput {
        HackerOneReportInput {
            team_handle: "acme".to_string(),
            title: "XSS di halaman cari".to_string(),
            vulnerability_information: long_vuln(),
            impact: None,
            severity_rating: None,
            attachment_refs: vec![],
        }
    }

    /// Stub multi-request: melayani daftar (status, body) berurutan,
    /// menangkap tiap request untuk assertion.
    fn serve_many(
        responses: Vec<(u16, String)>,
    ) -> (
        String,
        Receiver<crate::test_support::CapturedRequest>,
        std::thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("stub: bind gagal");
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            listener.set_nonblocking(true).ok();
            let deadline = std::time::Instant::now() + Duration::from_secs(15);
            let mut idx = 0usize;
            while idx < responses.len() {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut reader =
                            BufReader::new(stream.try_clone().expect("stub: try_clone"));
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }
                        let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
                        let method = parts.first().copied().unwrap_or("").to_string();
                        let path = parts.get(1).copied().unwrap_or("").to_string();
                        let mut headers: HashMap<String, String> = HashMap::new();
                        let mut content_length = 0usize;
                        loop {
                            let mut line = String::new();
                            match reader.read_line(&mut line) {
                                Ok(0) | Err(_) => break,
                                Ok(_) => {
                                    let trimmed = line.trim();
                                    if trimmed.is_empty() {
                                        break;
                                    }
                                    if let Some((k, v)) = trimmed.split_once(':') {
                                        let key = k.trim().to_ascii_lowercase();
                                        let val = v.trim().to_string();
                                        if key == "content-length" {
                                            content_length = val.parse().unwrap_or(0);
                                        }
                                        headers.insert(key, val);
                                    }
                                }
                            }
                        }
                        let mut body_bytes = vec![0u8; content_length];
                        if content_length > 0 {
                            let _ = reader.read_exact(&mut body_bytes);
                        }
                        let _ = tx.send(crate::test_support::CapturedRequest {
                            method,
                            path,
                            headers,
                            body: body_bytes,
                        });
                        let (status, body) = &responses[idx];
                        idx += 1;
                        let reason = match status {
                            200 => "OK",
                            201 => "Created",
                            401 => "Unauthorized",
                            404 => "Not Found",
                            422 => "Unprocessable Entity",
                            _ => "Status",
                        };
                        let response = format!(
                            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        if std::time::Instant::now() > deadline {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => return,
                }
            }
        });
        (format!("http://127.0.0.1:{port}"), rx, handle)
    }

    #[test]
    fn base64_encode_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"user:token"), "dXNlcjp0b2tlbg==");
    }

    #[test]
    fn parse_credentials_ok_missing_corrupt_incomplete() {
        assert_eq!(
            parse_hackerone_credentials(Some("{\"username\":\"u\",\"token\":\"t\"}")).unwrap(),
            HackerOneCredentials {
                username: "u".to_string(),
                token: "t".to_string()
            }
        );
        assert_eq!(
            parse_hackerone_credentials(None).unwrap_err().code,
            "h1.missingCreds"
        );
        assert_eq!(
            parse_hackerone_credentials(Some("")).unwrap_err().code,
            "h1.missingCreds"
        );
        assert_eq!(
            parse_hackerone_credentials(Some("{ rusak"))
                .unwrap_err()
                .code,
            "h1.corruptCreds"
        );
        assert_eq!(
            parse_hackerone_credentials(Some("{\"username\":\"u\"}"))
                .unwrap_err()
                .code,
            "h1.incompleteCreds"
        );
        assert_eq!(
            parse_hackerone_credentials(Some("{\"username\":\"  \",\"token\":\"t\"}"))
                .unwrap_err()
                .code,
            "h1.incompleteCreds"
        );
        // Serialize memangkas spasi.
        assert_eq!(
            serialize_hackerone_credentials(&HackerOneCredentials {
                username: "  u ".to_string(),
                token: " t ".to_string()
            }),
            "{\"username\":\"u\",\"token\":\"t\"}"
        );
    }

    #[test]
    fn submit_success_posts_jsonapi_body_with_basic_auth() {
        let (base, rx, handle) = serve_once(201, r#"{"data":{"id":"1234567","type":"report"}}"#);
        let out = submit_to_hackerone(&creds(), &input(), &base).unwrap();
        assert_eq!(out.report_id, "1234567");
        assert_eq!(out.url, "https://hackerone.com/reports/1234567");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/v1/hackers/reports");
        assert_eq!(
            req.headers.get("authorization").unwrap(),
            "Basic YXBpLXVzZXI6dG9rZW4tcmFoYXNpYQ=="
        );
        assert_eq!(req.headers.get("content-type").unwrap(), "application/json");
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["data"]["type"], "report");
        assert_eq!(body["data"]["attributes"]["team_handle"], "acme");
        assert_eq!(body["data"]["attributes"]["severity_rating"], "medium");
        assert_eq!(
            body["data"]["attributes"]["impact"],
            "Lihat bagian Impact pada laporan."
        );
        assert!(body["data"]["attributes"].get("attachment_ids").is_none());
        handle.join().unwrap();
    }

    #[test]
    fn submit_validation_errors() {
        let mut bad = input();
        bad.team_handle = "   ".to_string();
        assert_eq!(
            submit_to_hackerone(&creds(), &bad, "").unwrap_err().code,
            "h1.invalidTeamHandle"
        );
        let mut bad = input();
        bad.team_handle = "x".repeat(101);
        assert_eq!(
            submit_to_hackerone(&creds(), &bad, "").unwrap_err().code,
            "h1.invalidTeamHandle"
        );
        let mut bad = input();
        bad.title = "x".repeat(501);
        assert_eq!(
            submit_to_hackerone(&creds(), &bad, "").unwrap_err().code,
            "h1.invalidTitle"
        );
        let mut bad = input();
        bad.vulnerability_information = "terlalu pendek".to_string();
        assert_eq!(
            submit_to_hackerone(&creds(), &bad, "").unwrap_err().code,
            "h1.contentTooShort"
        );
    }

    #[test]
    fn submit_401_maps_to_bad_credentials_and_422_with_detail() {
        let (base, _rx, handle) = serve_once(401, r#"{"errors":[{"detail":"bad"}]}"#);
        assert_eq!(
            submit_to_hackerone(&creds(), &input(), &base)
                .unwrap_err()
                .code,
            "h1.badCredentials"
        );
        handle.join().unwrap();
        let (base, _rx, handle) = serve_once(
            422,
            r#"{"errors":[{"detail":"team_handle tidak dikenal"}]}"#,
        );
        let err = submit_to_hackerone(&creds(), &input(), &base).unwrap_err();
        assert_eq!(err.code, "h1.submitRejected422");
        assert_eq!(err.param("detail"), Some(": team_handle tidak dikenal"));
        handle.join().unwrap();
        // 422 tanpa detail → hint.
        let (base, _rx, handle) = serve_once(422, r#"{}"#);
        assert_eq!(
            submit_to_hackerone(&creds(), &input(), &base)
                .unwrap_err()
                .code,
            "h1.submitRejected422Hint"
        );
        handle.join().unwrap();
    }

    #[test]
    fn submit_missing_id_and_unreachable() {
        let (base, _rx, handle) = serve_once(201, r#"{"data":{}}"#);
        assert_eq!(
            submit_to_hackerone(&creds(), &input(), &base)
                .unwrap_err()
                .code,
            "h1.noReportId"
        );
        handle.join().unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert_eq!(
            submit_to_hackerone(&creds(), &input(), &format!("http://127.0.0.1:{port}"))
                .unwrap_err()
                .code,
            "h1.unreachable"
        );
    }

    #[test]
    fn validate_attachment_files_all_limits() {
        assert_eq!(
            validate_attachment_files(&[]).unwrap_err().code,
            "h1.noAttachments"
        );
        let many: Vec<AttachmentFile> = (0..6)
            .map(|i| AttachmentFile {
                file_name: format!("f{i}.png"),
                content_type: None,
                data: vec![1],
            })
            .collect();
        let err = validate_attachment_files(&many).unwrap_err();
        assert_eq!(err.code, "h1.tooManyAttachmentsChosen");
        assert_eq!(err.param("count"), Some("6"));
        let bad_name = |name: &str| AttachmentFile {
            file_name: name.to_string(),
            content_type: None,
            data: vec![1],
        };
        assert_eq!(
            validate_attachment_files(&[bad_name("a/b.png")])
                .unwrap_err()
                .code,
            "h1.invalidAttachmentName"
        );
        assert_eq!(
            validate_attachment_files(&[bad_name("a\\b.png")])
                .unwrap_err()
                .code,
            "h1.invalidAttachmentName"
        );
        assert_eq!(
            validate_attachment_files(&[bad_name("   ")])
                .unwrap_err()
                .code,
            "h1.invalidAttachmentName"
        );
        assert_eq!(
            validate_attachment_files(&[AttachmentFile {
                file_name: "kosong.png".to_string(),
                content_type: None,
                data: vec![],
            }])
            .unwrap_err()
            .code,
            "h1.emptyAttachment"
        );
        let err = validate_attachment_files(&[AttachmentFile {
            file_name: "besar.bin".to_string(),
            content_type: None,
            data: vec![0u8; MAX_ATTACHMENT_BYTES + 1],
        }])
        .unwrap_err();
        assert_eq!(err.code, "h1.attachmentTooLargeDetailed");
        assert_eq!(err.param("size"), Some("10.0"));
        assert_eq!(err.param("max"), Some("10"));
        // Batas pas: 5 file × 10 MB lolos.
        let ok: Vec<AttachmentFile> = (0..5)
            .map(|i| AttachmentFile {
                file_name: format!("f{i}.png"),
                content_type: Some("image/png".to_string()),
                data: vec![1u8; MAX_ATTACHMENT_BYTES],
            })
            .collect();
        assert!(validate_attachment_files(&ok).is_ok());
    }

    #[test]
    fn create_intent_and_upload_multipart() {
        let (base, rx, handle) =
            serve_once(201, r#"{"data":{"id":"intent-9","type":"report-intent"}}"#);
        let id = create_report_intent(&creds(), "acme", "deskripsi", &base).unwrap();
        assert_eq!(id, "intent-9");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.path, "/v1/hackers/report_intents");
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();
        assert_eq!(body["data"]["attributes"]["team_handle"], "acme");
        handle.join().unwrap();

        // Upload: dua file → dua id, body multipart files[].
        let (base, rx, handle) = serve_once(200, r#"{"data":[{"id":"att-1"},{"id":"att-2"}]}"#);
        let files = vec![
            AttachmentFile {
                file_name: "bukti.png".to_string(),
                content_type: Some("image/png".to_string()),
                data: b"PNGDATA".to_vec(),
            },
            AttachmentFile {
                file_name: "log.txt".to_string(),
                content_type: None,
                data: b"isi log".to_vec(),
            },
        ];
        let refs = upload_intent_attachments(&creds(), "intent-9", &files, &base).unwrap();
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].id, "att-1");
        assert_eq!(refs[0].file_name, "bukti.png");
        assert_eq!(refs[1].id, "att-2");
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req.path, "/v1/hackers/report_intents/intent-9/attachments");
        let ct = req.headers.get("content-type").unwrap();
        assert!(ct.starts_with("multipart/form-data; boundary="));
        let body = String::from_utf8_lossy(&req.body);
        assert!(body.contains("name=\"files[]\"; filename=\"bukti.png\""));
        assert!(body.contains("Content-Type: image/png"));
        assert!(body.contains("PNGDATA"));
        assert!(body.contains("filename=\"log.txt\""));
        assert!(body.contains("Content-Type: application/octet-stream"));
        handle.join().unwrap();
    }

    #[test]
    fn upload_no_ids_is_error_and_404_maps() {
        let (base, _rx, handle) = serve_once(200, r#"{"data":[]}"#);
        let files = vec![AttachmentFile {
            file_name: "a.png".to_string(),
            content_type: None,
            data: vec![1],
        }];
        assert_eq!(
            upload_intent_attachments(&creds(), "i1", &files, &base)
                .unwrap_err()
                .code,
            "h1.noAttachmentIds"
        );
        handle.join().unwrap();
        let (base, _rx, handle) = serve_once(404, r#"{}"#);
        assert_eq!(
            create_report_intent(&creds(), "acme", "d", &base)
                .unwrap_err()
                .code,
            "h1.notFound"
        );
        handle.join().unwrap();
    }

    #[test]
    fn submit_with_attachments_full_flow_intent_upload_report() {
        let (base, rx, handle) = serve_many(vec![
            (201, r#"{"data":{"id":"intent-1"}}"#.to_string()),
            (200, r#"{"data":[{"id":"att-1"}]}"#.to_string()),
            (201, r#"{"data":{"id":"777"}}"#.to_string()),
        ]);
        let files = vec![AttachmentFile {
            file_name: "bukti.png".to_string(),
            content_type: None,
            data: b"data".to_vec(),
        }];
        let out = submit_to_hackerone_with_attachments(&creds(), &input(), &files, &base).unwrap();
        assert_eq!(out.report_id, "777");
        assert_eq!(out.attachment_ids, vec!["att-1".to_string()]);
        assert!(out.failed_attachments.is_empty());
        assert!(!out.attachments_skipped);
        // Request ke-3 (submit) harus membawa attachment_ids + {Fatt-1}.
        let mut last_body = Vec::new();
        for _ in 0..3 {
            let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            last_body = req.body;
        }
        let body: serde_json::Value = serde_json::from_slice(&last_body).unwrap();
        assert_eq!(
            body["data"]["attributes"]["attachment_ids"],
            json!(["att-1"])
        );
        assert!(body["data"]["attributes"]["vulnerability_information"]
            .as_str()
            .unwrap()
            .contains("{Fatt-1} bukti.png"));
        handle.join().unwrap();
    }

    #[test]
    fn submit_with_attachments_intent_fails_falls_back_without_attachments() {
        // Intent 422 → laporan tetap dikirim tanpa lampiran.
        let (base, _rx, handle) = serve_many(vec![
            (
                422,
                r#"{"errors":[{"detail":"Report Assistant tidak aktif"}]}"#.to_string(),
            ),
            (201, r#"{"data":{"id":"888"}}"#.to_string()),
        ]);
        let files = vec![AttachmentFile {
            file_name: "bukti.png".to_string(),
            content_type: None,
            data: b"data".to_vec(),
        }];
        let out = submit_to_hackerone_with_attachments(&creds(), &input(), &files, &base).unwrap();
        assert_eq!(out.report_id, "888");
        assert!(out.attachment_ids.is_empty());
        assert!(out.attachments_skipped);
        assert_eq!(out.failed_attachments.len(), 1);
        assert_eq!(out.failed_attachments[0].file_name, "bukti.png");
        handle.join().unwrap();
    }

    #[test]
    fn submit_with_attachments_upload_fails_keeps_report() {
        // Intent OK, upload 404 → laporan tetap dikirim, refs kosong.
        let (base, _rx, handle) = serve_many(vec![
            (201, r#"{"data":{"id":"intent-1"}}"#.to_string()),
            (404, r#"{}"#.to_string()),
            (201, r#"{"data":{"id":"999"}}"#.to_string()),
        ]);
        let files = vec![AttachmentFile {
            file_name: "bukti.png".to_string(),
            content_type: None,
            data: b"data".to_vec(),
        }];
        let out = submit_to_hackerone_with_attachments(&creds(), &input(), &files, &base).unwrap();
        assert_eq!(out.report_id, "999");
        assert!(out.attachment_ids.is_empty());
        assert!(!out.attachments_skipped);
        assert_eq!(out.failed_attachments.len(), 1);
        handle.join().unwrap();
    }

    #[test]
    fn submit_with_attachments_no_files_is_plain_submit() {
        let (base, _rx, handle) = serve_once(201, r#"{"data":{"id":"555"}}"#);
        let out = submit_to_hackerone_with_attachments(&creds(), &input(), &[], &base).unwrap();
        assert_eq!(out.report_id, "555");
        assert!(!out.attachments_skipped);
        assert!(out.failed_attachments.is_empty());
        handle.join().unwrap();
    }

    #[test]
    fn parse_my_reports_page_states_and_urls() {
        let page = parse_my_reports_page(&json!({
            "data": [
                {"id": "1", "attributes": {"title": "XSS", "state": "triaged", "severity_rating": "high", "created_at": "2026-01-01T00:00:00Z", "url": "https://hackerone.com/reports/1"}},
                {"id": "2", "attributes": {"title": "Aneh", "state": "keadaan-baru", "severity_rating": "super", "created_at": "2026-01-02T00:00:00Z", "url": "https://evil.com/reports/2"}},
                {"id": "3", "attributes": {"title": "Tanpa relasi", "state": "resolved", "severity_rating": "critical", "created_at": "2026-01-03T00:00:00Z"}},
                {"id": "", "attributes": {"title": "Tanpa id"}},
                {"id": "4", "attributes": {"title": "Dengan tim", "state": "new", "severity_rating": "low", "created_at": "2026-01-04T00:00:00Z"}, "relationships": {"team": {"data": {"attributes": {"handle": "acme"}}}}}
            ],
            "links": {"next": "https://api.hackerone.com/v1/hackers/me/reports?page[number]=2"}
        }))
        .unwrap();
        assert_eq!(page.reports.len(), 4);
        assert_eq!(page.reports[0].state, HackerOneReportState::Triaged);
        assert_eq!(page.reports[0].severity_rating, HackerOneSeverity::High);
        assert_eq!(page.reports[0].url, "https://hackerone.com/reports/1");
        // State tak dikenal → unknown; severity tak dikenal → none;
        // URL bukan hackerone.com → dibuat dari id.
        assert_eq!(page.reports[1].state, HackerOneReportState::Unknown);
        assert_eq!(page.reports[1].severity_rating, HackerOneSeverity::None);
        assert_eq!(page.reports[1].url, "https://hackerone.com/reports/2");
        assert_eq!(page.reports[2].url, "https://hackerone.com/reports/3");
        assert_eq!(page.reports[3].team_handle.as_deref(), Some("acme"));
        assert!(page.next_url.is_some());
        // Bukan objek / data bukan array → error.
        assert_eq!(
            parse_my_reports_page(&json!(null)).unwrap_err().code,
            "h1.invalidResponse"
        );
        assert_eq!(
            parse_my_reports_page(&json!({"data": {}}))
                .unwrap_err()
                .code,
            "h1.invalidResponseList"
        );
    }

    #[test]
    fn validate_imported_reports_limits() {
        assert_eq!(
            validate_imported_reports(&json!({"bukan": "array"}))
                .unwrap_err()
                .code,
            "h1reports.invalid"
        );
        let many: Vec<serde_json::Value> = (0..101)
            .map(|i| json!({"id": format!("{i}"), "attributes": {}}))
            .collect();
        assert_eq!(
            validate_imported_reports(&json!(many)).unwrap_err().code,
            "h1reports.tooMany"
        );
        assert_eq!(
            validate_imported_reports(&json!([{"id": ""}]))
                .unwrap_err()
                .code,
            "h1reports.invalidEntry"
        );
        let ok = validate_imported_reports(&json!([
            {"id": "7", "attributes": {"title": "T", "state": "spam", "severity_rating": "low", "created_at": "2026-01-01"}}
        ]))
        .unwrap();
        assert_eq!(ok[0].state, HackerOneReportState::Spam);
    }

    #[test]
    fn list_my_reports_follows_next_dedupes_and_sorts_desc() {
        // Stub dua halaman khusus (serve_two_pages): halaman 1
        // mengembalikan links.next absolut ke halaman 2 di port sama.
        let (base, rx, handle) = serve_two_pages();
        let reports = list_my_reports(&creds(), &base).unwrap();
        // Halaman 1: id 1 (2026-01-02), id 2 (2026-01-01).
        // Halaman 2: id 2 duplikat (first-wins → versi halaman 1),
        // id 3 (2026-01-03). Urut desc: 3, 1, 2.
        assert_eq!(reports.len(), 3);
        assert_eq!(reports[0].id, "3");
        assert_eq!(reports[1].id, "1");
        assert_eq!(reports[2].id, "2");
        assert_eq!(reports[2].title, "Dua-h1");
        let req1 = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(req1.path.contains("page[number]=1"));
        assert!(req1.path.contains("page[size]=25"));
        let req2 = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(req2.path.contains("page[number]=2"));
        handle.join().unwrap();
    }

    /// Stub dua halaman khusus test list: halaman 1 mengembalikan
    /// links.next absolut ke halaman 2 di port yang sama.
    fn serve_two_pages() -> (
        String,
        Receiver<crate::test_support::CapturedRequest>,
        std::thread::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("stub: bind gagal");
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            listener.set_nonblocking(true).ok();
            let deadline = std::time::Instant::now() + Duration::from_secs(15);
            let mut served = 0usize;
            while served < 2 {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut reader =
                            BufReader::new(stream.try_clone().expect("stub: try_clone"));
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }
                        let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
                        let method = parts.first().copied().unwrap_or("").to_string();
                        let path = parts.get(1).copied().unwrap_or("").to_string();
                        // Baca header sampai baris kosong.
                        loop {
                            let mut line = String::new();
                            match reader.read_line(&mut line) {
                                Ok(0) | Err(_) => break,
                                Ok(_) => {
                                    if line.trim().is_empty() {
                                        break;
                                    }
                                }
                            }
                        }
                        let _ = tx.send(crate::test_support::CapturedRequest {
                            method,
                            path,
                            headers: HashMap::new(),
                            body: vec![],
                        });
                        served += 1;
                        let body = if served == 1 {
                            format!(
                                r#"{{"data":[
                                    {{"id":"1","attributes":{{"title":"Satu","state":"new","severity_rating":"low","created_at":"2026-01-02T00:00:00Z"}}}},
                                    {{"id":"2","attributes":{{"title":"Dua-h1","state":"triaged","severity_rating":"high","created_at":"2026-01-01T00:00:00Z"}}}}
                                ],"links":{{"next":"http://127.0.0.1:{port}/v1/hackers/me/reports?page[number]=2&page[size]=25"}}}}"#
                            )
                        } else {
                            r#"{"data":[
                                {"id":"2","attributes":{"title":"Dua-h2","state":"new","severity_rating":"low","created_at":"2026-01-05T00:00:00Z"}},
                                {"id":"3","attributes":{"title":"Tiga","state":"resolved","severity_rating":"critical","created_at":"2026-01-03T00:00:00Z"}}
                            ],"links":{"next":null}}"#.to_string()
                        };
                        let response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(response.as_bytes());
                        let _ = stream.flush();
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        if std::time::Instant::now() > deadline {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => return,
                }
            }
        });
        (base, rx, handle)
    }

    #[test]
    fn list_my_reports_401_is_bad_credentials() {
        let (base, _rx, handle) = serve_once(401, r#"{}"#);
        assert_eq!(
            list_my_reports(&creds(), &base).unwrap_err().code,
            "h1.badCredentials"
        );
        handle.join().unwrap();
    }

    #[test]
    fn load_save_hackerone_reports_roundtrip_and_defaults() {
        let dir = tmpdir();
        // Hilang → kosong.
        let loaded = load_hackerone_reports(&dir).unwrap();
        assert_eq!(loaded.imported_at, None);
        assert!(loaded.reports.is_empty());
        let input = json!({
            "reports": [
                {"id": "9", "attributes": {"title": "T", "state": "resolved", "severity_rating": "high", "created_at": "2026-01-01T00:00:00Z"}}
            ]
        });
        let saved = save_hackerone_reports(&dir, &input).unwrap();
        assert!(saved.imported_at.is_some());
        assert_eq!(saved.reports.len(), 1);
        assert_eq!(saved.reports[0].id, "9");
        let loaded = load_hackerone_reports(&dir).unwrap();
        assert_eq!(loaded, saved);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(hackerone_reports_path(&dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        // importedAt eksplisit dipertahankan.
        let input2 = json!({"importedAt": 1234567890_i64, "reports": []});
        let saved2 = save_hackerone_reports(&dir, &input2).unwrap();
        assert_eq!(saved2.imported_at, Some(1234567890));
        // JSON rusak → h1reports.invalidJson.
        fs::write(hackerone_reports_path(&dir), "{ rusak").unwrap();
        assert_eq!(
            load_hackerone_reports(&dir).unwrap_err().code,
            "h1reports.invalidJson"
        );
    }
}
