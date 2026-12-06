//! Command HackerOne — port handler `bounty:submit-report-hackerone`,
//! `bounty:get-hackerone-reports`,
//! `bounty:import-hackerone-reports`, dan
//! `bounty:open-hackerone-report` dari `electron/main.ts`
//! (Fase T8).
//!
//! Kredensial dibaca dari KeyVault provider 'hackerone' (JSON
//! `{"username","token"}` — susunan bridge T3/T7, tanpa command
//! baru). Semua HTTP memakai fungsi core T8 yang menerima
//! `base_url` eksplisit — string kosong berarti default
//! `api.hackerone.com`; test TIDAK PERNAH memanggil host itu.
//! Token TIDAK PERNAH ditulis ke log/audit/output.
//!
//! HTTP core sinkron (ureq, timeout sampai 120 dtk) — command
//! jaringan berjalan di `spawn_blocking`. Command-command ini
//! BELUM teruji compile/run (app crate tidak bisa cargo check di
//! sandbox, batasan T1) — verifikasi di sini hanya struktural
//! (rustfmt + verify script + kontrak nama dengan bridge).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::hackerone::{
    list_my_reports, load_hackerone_reports, parse_hackerone_credentials, save_hackerone_reports,
    submit_to_hackerone, submit_to_hackerone_with_attachments, AttachmentFile,
    HackerOneCredentials, HackerOneReportInput, HackerOneReportsFile, ImportedReport,
    MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES,
};
use bountyswarm_core::keyvault::{KeyVault, KeyVaultError};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::keyvault::OkResponse;
use super::{map_tool_error, now_millis, AppState, CommandError};

/// `{ok, simulated, reportId, url, attachmentIds,
/// failedAttachments, attachmentsSkipped}` — bentuk
/// `submit-report-hackerone` Electron.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitHackerOneResponse {
    pub ok: bool,
    pub simulated: bool,
    pub report_id: String,
    pub url: String,
    pub attachment_ids: Vec<String>,
    pub failed_attachments: Vec<bountyswarm_core::hackerone::AttachmentFailure>,
    pub attachments_skipped: bool,
}

/// `{ok, importedAt, reports}` — bentuk
/// `import-hackerone-reports` Electron.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportHackerOneResponse {
    pub ok: bool,
    pub imported_at: Option<i64>,
    pub reports: Vec<ImportedReport>,
}

/// Baca kredensial HackerOne dari KeyVault (provider 'hackerone').
/// Pemetaan error keychain mengikuti `commands::keyvault`.
fn load_h1_credentials(user_data_dir: &Path) -> Result<HackerOneCredentials, CommandError> {
    let vault = KeyVault::with_keyring(user_data_dir);
    let stored = vault.get_api_key("hackerone").map_err(|e| match e {
        KeyVaultError::UnsupportedProvider(_) => {
            CommandError::coded("provider.unknown", "Unknown provider.")
        }
        KeyVaultError::InvalidKeyLength => CommandError::raw(
            "keyvault.invalidKeyLength",
            "API key looks invalid (length 8–512 expected).",
        ),
        KeyVaultError::BackendUnavailable(msg) => {
            CommandError::raw("keyvault.backendUnavailable", msg)
        }
        KeyVaultError::MetadataIo(e) => CommandError::raw(
            "keyvault.metadataIo",
            format!("Key metadata could not be read or written: {e}"),
        ),
    })?;
    parse_hackerone_credentials(stored.as_deref()).map_err(map_tool_error)
}

/// Severity HackerOne yang dikenal — selain itu default 'medium'
/// (persis Electron).
fn normalize_severity(severity_rating: &str) -> String {
    match severity_rating {
        "none" | "low" | "medium" | "high" | "critical" => severity_rating.to_string(),
        _ => "medium".to_string(),
    }
}

/// Baca file lampiran dari path yang dipilih Bos lewat dialog.
/// Batas 5 × 10 MB + nama file saja (tanpa direktori) — persis
/// Electron (`h1.tooManyAttachments` / `h1.attachmentNotFound` /
/// `h1.attachmentTooLarge`).
fn read_attachment_files(paths: &[String]) -> Result<Vec<AttachmentFile>, CommandError> {
    if paths.len() > MAX_ATTACHMENTS {
        return Err(CommandError::coded_params(
            "h1.tooManyAttachments",
            format!("Maksimum {MAX_ATTACHMENTS} lampiran per laporan."),
            json!({ "max": MAX_ATTACHMENTS }),
        ));
    }
    let mut files = Vec::new();
    for p in paths {
        let path = PathBuf::from(p);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file());
        let Some(meta) = meta else {
            return Err(CommandError::coded_params(
                "h1.attachmentNotFound",
                format!("Lampiran tidak ditemukan: {name}"),
                json!({ "name": name }),
            ));
        };
        if meta.len() > MAX_ATTACHMENT_BYTES as u64 {
            return Err(CommandError::coded_params(
                "h1.attachmentTooLarge",
                format!("Lampiran terlalu besar: {name}"),
                json!({ "name": name, "max": MAX_ATTACHMENT_BYTES / 1_048_576 }),
            ));
        }
        let data = std::fs::read(&path).map_err(|e| {
            CommandError::raw(
                "files.ioFailed",
                format!("Gagal membaca lampiran {name}: {e}"),
            )
        })?;
        files.push(AttachmentFile {
            file_name: name,
            content_type: None,
            data,
        });
    }
    Ok(files)
}

/// Kirim draf laporan sungguhan ke HackerOne.
#[tauri::command]
pub async fn submit_report_hackerone(
    state: State<'_, Arc<AppState>>,
    team_handle: String,
    title: String,
    markdown: String,
    severity_rating: String,
    attachment_paths: Option<Vec<String>>,
) -> Result<SubmitHackerOneResponse, CommandError> {
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let severity = normalize_severity(&severity_rating);
        let creds = load_h1_credentials(&user_data_dir)?;
        let files = match &attachment_paths {
            Some(paths) => read_attachment_files(paths)?,
            None => Vec::new(),
        };
        let mut input = HackerOneReportInput::new(team_handle.clone(), title, markdown);
        input.severity_rating = Some(severity);
        if files.is_empty() {
            let result = submit_to_hackerone(&creds, &input, "").map_err(map_tool_error)?;
            audit(
                &user_data_dir,
                AuditEvent::ReportSubmitted,
                &json!({ "simulated": false, "hackerone": true, "reportId": result.report_id, "teamHandle": team_handle.chars().take(100).collect::<String>() }),
            );
            return Ok(SubmitHackerOneResponse {
                ok: true,
                simulated: false,
                report_id: result.report_id,
                url: result.url,
                attachment_ids: vec![],
                failed_attachments: vec![],
                attachments_skipped: false,
            });
        }
        let result = submit_to_hackerone_with_attachments(&creds, &input, &files, "")
            .map_err(map_tool_error)?;
        if result.attachments_skipped {
            audit(
                &user_data_dir,
                AuditEvent::ReportAttachmentsSkipped,
                &json!({ "reportId": result.report_id, "failed": result.failed_attachments.len() }),
            );
        } else if !result.attachment_ids.is_empty() {
            audit(
                &user_data_dir,
                AuditEvent::ReportAttachmentsUploaded,
                &json!({ "reportId": result.report_id, "count": result.attachment_ids.len(), "failed": result.failed_attachments.len() }),
            );
        }
        audit(
            &user_data_dir,
            AuditEvent::ReportSubmitted,
            &json!({ "simulated": false, "hackerone": true, "reportId": result.report_id, "teamHandle": team_handle.chars().take(100).collect::<String>(), "attachmentIds": result.attachment_ids.len() }),
        );
        Ok(SubmitHackerOneResponse {
            ok: true,
            simulated: false,
            report_id: result.report_id,
            url: result.url,
            attachment_ids: result.attachment_ids,
            failed_attachments: result.failed_attachments,
            attachments_skipped: result.attachments_skipped,
        })
    })
    .await
    .map_err(|e| CommandError::raw("h1.unreachable", format!("Kirim laporan dibatalkan: {e}")))?
}

/// Laporan HackerOne yang diimpor (dari file simpanan).
#[tauri::command]
pub fn get_hackerone_reports(
    state: State<'_, Arc<AppState>>,
) -> Result<HackerOneReportsFile, CommandError> {
    load_hackerone_reports(&state.user_data_dir).map_err(map_tool_error)
}

/// Impor laporan Bos dari HackerOne (GET /v1/hackers/me/reports).
#[tauri::command]
pub async fn import_hackerone_reports(
    state: State<'_, Arc<AppState>>,
) -> Result<ImportHackerOneResponse, CommandError> {
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let creds = load_h1_credentials(&user_data_dir)?;
        match list_my_reports(&creds, "") {
            Ok(reports) => {
                let file = save_hackerone_reports(
                    &user_data_dir,
                    &json!({ "importedAt": now_millis(), "reports": reports }),
                )
                .map_err(map_tool_error)?;
                audit(
                    &user_data_dir,
                    AuditEvent::HackeroneImported,
                    &json!({ "count": file.reports.len() }),
                );
                Ok(ImportHackerOneResponse {
                    ok: true,
                    imported_at: file.imported_at,
                    reports: file.reports,
                })
            }
            Err(e) => {
                audit(
                    &user_data_dir,
                    AuditEvent::HackeroneImportFailed,
                    &json!({ "error": e.to_string() }),
                );
                Err(map_tool_error(e))
            }
        }
    })
    .await
    .map_err(|e| CommandError::raw("h1.unreachable", format!("Impor laporan dibatalkan: {e}")))?
}

/// Buka satu laporan di browser — HANYA URL laporan HackerOne.
/// Allowlist regex persis Electron
/// (`^https://hackerone\.com/reports/\d+$`), diperiksa di Rust
/// SEBELUM membuka (tanpa crate regex).
#[tauri::command]
pub fn open_hackerone_report(app: AppHandle, url: String) -> Result<OkResponse, CommandError> {
    let valid = url
        .strip_prefix("https://hackerone.com/reports/")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()));
    if !valid {
        return Err(CommandError::coded(
            "h1.invalidReportUrl",
            "URL laporan HackerOne tidak valid.",
        ));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| CommandError::raw("h1.openFailed", format!("Gagal membuka laporan: {e}")))?;
    Ok(OkResponse { ok: true })
}
