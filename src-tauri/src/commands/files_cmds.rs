//! Command file dialog — port handler `bounty:export-scope`,
//! `bounty:import-scope`, `bounty:export-history-csv`,
//! `bounty:export-backup`, `bounty:import-backup`,
//! `bounty:export-theme`, `bounty:import-theme`,
//! `bounty:export-report`, `bounty:pick-attachments`,
//! `bounty:export-audit-log`, `bounty:get-audit-log-info` dari
//! `electron/main.ts` (Fase T8).
//!
//! Dialog memakai `tauri-plugin-dialog` (`DialogExt`, API
//! `blocking_save_file` / `blocking_pick_file` /
//! `blocking_pick_files` — diverifikasi dari sumber plugin
//! 2.9.0 yang ter-resolve). Judul + defaultPath + filter SAMA
//! seperti Electron; batal → `{ok: false, cancelled: true}`,
//! bukan error. Validasi + IO tinggal di core — modul ini hanya
//! menerjemahkan dialog ↔ core, persis modul command lainnya.
//!
//! Semua command dialog berjalan di `spawn_blocking`: dialog
//! `blocking_*` + IO file sinkron tidak boleh memblokir runtime
//! async Tauri. Command-command ini BELUM teruji compile/run
//! (app crate tidak bisa cargo check di sandbox, batasan T1) —
//! verifikasi di sini hanya struktural (rustfmt + verify script
//! + kontrak nama dengan bridge).

use std::path::PathBuf;
use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::audit_export::{
    audit_log_filename, audit_log_info, audit_log_to_format, AuditExportFormat,
};
use bountyswarm_core::backup::{
    append_audit_lines, audit_lines_to_append, backup_filename, build_backup_file, read_audit_log,
    read_backup_parts, validate_backup_file,
};
use bountyswarm_core::csv_export::{csv_filename, history_to_csv};
use bountyswarm_core::hackerone::{MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES};
use bountyswarm_core::pdf::{render_report_pdf, sanitize_export_filename};
use bountyswarm_core::settings::save_settings as core_save_settings;
use bountyswarm_core::stores::history::{load_history, save_history};
use bountyswarm_core::stores::schedules::save_schedules;
use bountyswarm_core::stores::scope::save_scope as core_save_scope;
use bountyswarm_core::theme_file::{build_theme_file, theme_filename, validate_theme_file};
use bountyswarm_core::validators::{AccentChoice, PresetId};
use chrono::Local;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::settings::map_settings_error;
use super::texts::{
    attachment_reason_not_a_file, attachment_reason_over_limit, attachment_reason_too_big,
    dialog_title,
};
use super::{lock_or_recover, map_tool_error, now_millis, AppState, CommandError};

/// `{ok, cancelled?, path?}` — bentuk yang sama dengan handler
/// Electron (batal → `{ok: false, cancelled: true}`).
#[derive(Debug, Serialize)]
pub struct FileOpResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl FileOpResponse {
    fn cancelled() -> Self {
        FileOpResponse {
            ok: false,
            cancelled: Some(true),
            path: None,
        }
    }

    fn done(path: PathBuf) -> Self {
        FileOpResponse {
            ok: true,
            cancelled: None,
            path: Some(path.to_string_lossy().into_owned()),
        }
    }
}

/// `{ok, cancelled?, scope?}` — bentuk `import-scope` Electron
/// (batal → `{ok: false, cancelled: true}`, bukan error).
#[derive(Debug, Serialize)]
pub struct ImportScopeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<bountyswarm_core::scope::ScopeFile>,
}
#[derive(Debug, Serialize)]
pub struct ExportHistoryCsvResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scans: Option<usize>,
}

/// Jumlah bagian cadangan — bentuk `counts` Electron.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCounts {
    pub scans: usize,
    pub schedules: usize,
    pub programs: usize,
    pub audit_lines: usize,
}

/// `{ok, path?, counts?, warnings?}` — bentuk `export-backup`.
#[derive(Debug, Serialize)]
pub struct ExportBackupResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counts: Option<BackupCounts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warnings: Option<Vec<String>>,
}

/// `{ok, errors?, restored?}` — bentuk `import-backup` Electron.
/// `errors` berisi KODE error (bukan pesan) — bridge yang
/// menerjemahkannya via katalog `errors.ts` ke bahasa UI aktif,
/// persis pesan yang dikembalikan Electron.
#[derive(Debug, Serialize)]
pub struct ImportBackupResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub errors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restored: Option<RestoredCounts>,
}

/// Jumlah bagian yang dipulihkan — bentuk `restored` Electron.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredCounts {
    pub scans: usize,
    pub schedules: usize,
    pub programs: usize,
    pub audit_appended: usize,
}

/// `{ok, errors?, settings?, path?}` — bentuk `import-theme`.
/// `errors` berisi KODE error (bridge yang menerjemahkan).
#[derive(Debug, Serialize)]
pub struct ImportThemeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub errors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<bountyswarm_core::settings::AppSettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// `{lines, firstTs, lastTs, skipped}` — bentuk
/// `get-audit-log-info` Electron.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogInfoResponse {
    pub lines: usize,
    pub first_ts: Option<String>,
    pub last_ts: Option<String>,
    pub skipped: usize,
}

/// `{ok, path?, lines?, skipped?}` — bentuk `export-audit-log`.
#[derive(Debug, Serialize)]
pub struct ExportAuditLogResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<usize>,
}

/// Satu lampiran terpilih — bentuk `ReportAttachment` di preload.ts.
#[derive(Debug, Serialize)]
pub struct PickedAttachment {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Satu lampiran yang dilewati — bentuk `skipped` Electron.
#[derive(Debug, Serialize)]
pub struct SkippedAttachment {
    pub name: String,
    pub reason: String,
}

/// `{ok, files, skipped}` — bentuk `pick-attachments` Electron.
#[derive(Debug, Serialize)]
pub struct PickAttachmentsResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    pub files: Vec<PickedAttachment>,
    pub skipped: Vec<SkippedAttachment>,
}

/// Tema untuk audit `theme.exported` / `theme.imported` — nilai
/// serialisasi JSON ('system' | 'dark' | 'light').
fn theme_audit_value(theme: &bountyswarm_core::settings::ThemeChoice) -> String {
    serde_json::to_value(theme)
        .and_then(|v| serde_json::from_value::<String>(v))
        .unwrap_or_else(|_| "system".to_string())
}

/// Aksen untuk audit `theme.exported` / `theme.imported` — Electron
/// mengaudit preset ('blue' | ...) atau 'custom'.
fn accent_audit_value(accent: &AccentChoice) -> String {
    match accent {
        AccentChoice::Preset { preset } => match preset {
            PresetId::Blue => "blue".to_string(),
            PresetId::Green => "green".to_string(),
            PresetId::Purple => "purple".to_string(),
            PresetId::Orange => "orange".to_string(),
            PresetId::Red => "red".to_string(),
            PresetId::Teal => "teal".to_string(),
        },
        AccentChoice::Custom { .. } => "custom".to_string(),
    }
}

/// Dialog simpan file (blokir — panggil dari `spawn_blocking`).
/// `None` = Bos membatalkan dialog.
fn save_dialog(
    app: &AppHandle,
    title: &str,
    file_name: &str,
    filter_name: &str,
    extension: &str,
) -> Option<PathBuf> {
    app.dialog()
        .file()
        .set_title(title)
        .set_file_name(file_name)
        .add_filter(filter_name, &[extension])
        .blocking_save_file()?
        .as_path()
        .map(|p| p.to_path_buf())
}

/// Dialog buka satu file (blokir — panggil dari `spawn_blocking`).
/// `None` = Bos membatalkan dialog.
fn open_dialog(
    app: &AppHandle,
    title: &str,
    filter_name: &str,
    extension: &str,
) -> Option<PathBuf> {
    app.dialog()
        .file()
        .set_title(title)
        .add_filter(filter_name, &[extension])
        .blocking_pick_file()?
        .as_path()
        .map(|p| p.to_path_buf())
}

/// Tulis teks ke file — gagal IO → error mentah (tidak ada kode
/// katalog untuk gagal tulis file ekspor, seperti Electron yang
/// melempar Error mentah dari `writeFile`).
fn write_text_file(path: &PathBuf, contents: &str) -> Result<(), CommandError> {
    std::fs::write(path, contents)
        .map_err(|e| CommandError::raw("files.ioFailed", format!("Gagal menulis file: {e}")))
}

/// Baca + parse JSON dari file — gagal baca → error mentah;
/// JSON rusak → `None` (pemanggil memakai kode katalog yang sesuai).
fn read_json_file(path: &PathBuf) -> Result<Option<serde_json::Value>, CommandError> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| CommandError::raw("files.ioFailed", format!("Gagal membaca file: {e}")))?;
    Ok(serde_json::from_str(&text).ok())
}

/// Ekspor scope ke file JSON pilihan Bos (dialog simpan).
#[tauri::command]
pub async fn export_scope(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<FileOpResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lang = lock_or_recover(&state.language).clone();
        let scope = lock_or_recover(&state.scope).clone();
        let title = dialog_title(&lang, "exportScope");
        let Some(path) = save_dialog(&app, title, "bountyswarm-scope.json", "BountySwarm Scope (JSON)", "json") else {
            return Ok(FileOpResponse::cancelled());
        };
        let text = serde_json::to_string_pretty(&scope)
            .map_err(|e| CommandError::raw("files.ioFailed", format!("Gagal menulis file: {e}")))?;
        write_text_file(&path, &format!("{text}\n"))?;
        audit(
            &state.user_data_dir,
            AuditEvent::ScopeExported,
            &json!({ "programs": scope.programs.len(), "file": path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default() }),
        );
        Ok(FileOpResponse::done(path))
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Ekspor scope dibatalkan: {e}")))?
}

/// Impor scope dari file JSON (divalidasi penuh sebelum disimpan).
#[tauri::command]
pub async fn import_scope(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<ImportScopeResponse, CommandError> {
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "importScope");
        let Some(path) = open_dialog(&app, title, "BountySwarm Scope (JSON)", "json") else {
            return Ok(ImportScopeResponse {
                ok: false,
                cancelled: Some(true),
                scope: None,
            });
        };
        let parsed = match read_json_file(&path)? {
            Some(v) => v,
            None => {
                return Err(CommandError::coded(
                    "scope.invalidJson",
                    "File scope bukan JSON yang valid.",
                ))
            }
        };
        let saved = core_save_scope(&user_data_dir, &parsed).map_err(map_tool_error)?;
        *lock_or_recover(&state.scope) = saved.clone();
        audit(
            &user_data_dir,
            AuditEvent::ScopeImported,
            &json!({ "programs": saved.programs.len() }),
        );
        Ok(ImportScopeResponse {
            ok: true,
            cancelled: None,
            scope: Some(saved),
        })
    })
    .await
    .map_err(|e| CommandError::raw("scope.importFailed", format!("Impor scope dibatalkan: {e}")))?
}

/// Ekspor riwayat scan ke CSV (filter scanIds bila ada).
#[tauri::command]
pub async fn export_history_csv(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    scan_ids: Option<Vec<String>>,
) -> Result<ExportHistoryCsvResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let user_data_dir = state.user_data_dir.clone();
        let all = load_history(&user_data_dir).map_err(map_tool_error)?;
        let history = match &scan_ids {
            Some(ids) if !ids.is_empty() => all
                .into_iter()
                .filter(|r| ids.iter().any(|id| id == &r.id))
                .collect::<Vec<_>>(),
            _ => all,
        };
        let csv = history_to_csv(&history);
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "exportHistoryCsv");
        let Some(path) = save_dialog(&app, title, &csv_filename(Local::now()), "CSV", "csv") else {
            return Ok(ExportHistoryCsvResponse {
                ok: false,
                cancelled: Some(true),
                path: None,
                scans: None,
            });
        };
        write_text_file(&path, &csv)?;
        let count = history.len();
        audit(
            &user_data_dir,
            AuditEvent::HistoryExported,
            &json!({ "scans": count, "bytes": csv.len() }),
        );
        Ok(ExportHistoryCsvResponse {
            ok: true,
            cancelled: None,
            path: Some(path.to_string_lossy().into_owned()),
            scans: Some(count),
        })
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Ekspor CSV dibatalkan: {e}")))?
}

/// Cadangkan semua data ke satu file JSON.
#[tauri::command]
pub async fn export_backup(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<ExportBackupResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let user_data_dir = state.user_data_dir.clone();
        let (parts, warnings) = read_backup_parts(&user_data_dir);
        // Jumlah di `counts` memakai bagian SEBELUM pemotongan
        // (persis Electron: counts dari `parts`, sedangkan file
        // berisi potongan 100 scan / 5000 baris audit terakhir).
        let counts = BackupCounts {
            scans: parts.scans.len(),
            schedules: parts.schedules.len(),
            programs: parts.scope.programs.len(),
            audit_lines: parts.audit_log.len(),
        };
        let backup = build_backup_file(parts, now_millis());
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "exportBackup");
        let Some(path) = save_dialog(&app, title, &backup_filename(Local::now()), "JSON", "json") else {
            return Ok(ExportBackupResponse {
                ok: false,
                cancelled: Some(true),
                path: None,
                counts: None,
                warnings: None,
            });
        };
        let text = serde_json::to_string_pretty(&backup)
            .map_err(|e| CommandError::raw("files.ioFailed", format!("Gagal menulis file: {e}")))?;
        write_text_file(&path, &format!("{text}\n"))?;
        audit(
            &user_data_dir,
            AuditEvent::BackupExported,
            &json!({ "scans": counts.scans, "schedules": counts.schedules, "warnings": warnings.len() }),
        );
        Ok(ExportBackupResponse {
            ok: true,
            cancelled: None,
            path: Some(path.to_string_lossy().into_owned()),
            counts: Some(counts),
            warnings: Some(warnings),
        })
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Ekspor backup dibatalkan: {e}")))?
}

/// Pulihkan data dari file cadangan — semua bagian divalidasi DULU;
/// bila ada yang tidak valid, tidak ada yang ditulis.
#[tauri::command]
pub async fn import_backup(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<ImportBackupResponse, CommandError> {
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "importBackup");
        let Some(path) = open_dialog(&app, title, "JSON", "json") else {
            return Ok(ImportBackupResponse {
                ok: false,
                errors: None,
                restored: None,
            });
        };
        let parsed = match read_json_file(&path)? {
            Some(v) => v,
            None => {
                audit(
                    &user_data_dir,
                    AuditEvent::BackupRestoreFailed,
                    &json!({ "reason": "invalid_json" }),
                );
                return Ok(ImportBackupResponse {
                    ok: false,
                    errors: Some(vec!["backup.invalidJson".to_string()]),
                    restored: None,
                });
            }
        };
        let backup = match validate_backup_file(&parsed) {
            Ok(b) => b,
            Err(codes) => {
                audit(
                    &user_data_dir,
                    AuditEvent::BackupRestoreFailed,
                    &json!({ "reason": "validation", "errors": codes.len() }),
                );
                return Ok(ImportBackupResponse {
                    ok: false,
                    errors: Some(codes),
                    restored: None,
                });
            }
        };
        // Semua bagian valid — baru tulis (persis Electron).
        let scope = core_save_scope(
            &user_data_dir,
            &serde_json::to_value(&backup.scope).unwrap_or(serde_json::Value::Null),
        )
        .map_err(map_tool_error)?;
        let saved_scans = save_history(&user_data_dir, &backup.scans).map_err(map_tool_error)?;
        let schedules =
            save_schedules(&user_data_dir, &backup.schedules).map_err(map_tool_error)?;
        let settings = core_save_settings(
            &user_data_dir,
            &serde_json::to_value(&backup.settings).unwrap_or(serde_json::Value::Null),
        )
        .map_err(map_settings_error)?;
        *lock_or_recover(&state.scope) = scope.clone();
        *lock_or_recover(&state.schedules) = schedules.clone();
        *lock_or_recover(&state.settings) = settings.clone();
        *lock_or_recover(&state.language) = settings.language.clone();
        let existing = read_audit_log(&user_data_dir).map_err(map_tool_error)?;
        let to_append = audit_lines_to_append(&existing.lines, &backup.audit_log);
        let audit_appended =
            append_audit_lines(&user_data_dir, &to_append).map_err(map_tool_error)?;
        audit(
            &user_data_dir,
            AuditEvent::BackupRestored,
            &json!({ "scans": saved_scans.len(), "schedules": schedules.len(), "auditAppended": audit_appended }),
        );
        Ok(ImportBackupResponse {
            ok: true,
            errors: None,
            restored: Some(RestoredCounts {
                scans: saved_scans.len(),
                schedules: schedules.len(),
                programs: scope.programs.len(),
                audit_appended: audit_appended,
            }),
        })
    })
    .await
    .map_err(|e| CommandError::raw("backup.importFailed", format!("Impor backup dibatalkan: {e}")))?
}

/// Ekspor tema aktif ke file JSON.
#[tauri::command]
pub async fn export_theme(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<FileOpResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let settings = lock_or_recover(&state.settings).clone();
        let lang = settings.language.clone();
        let file = build_theme_file(&settings);
        let title = dialog_title(&lang, "exportTheme");
        let Some(path) = save_dialog(&app, title, &theme_filename(Local::now()), "JSON", "json") else {
            return Ok(FileOpResponse::cancelled());
        };
        let text = serde_json::to_string_pretty(&file)
            .map_err(|e| CommandError::raw("files.ioFailed", format!("Gagal menulis file: {e}")))?;
        write_text_file(&path, &format!("{text}\n"))?;
        audit(
            &state.user_data_dir,
            AuditEvent::ThemeExported,
            &json!({ "theme": theme_audit_value(&settings.theme), "accent": accent_audit_value(&settings.accent) }),
        );
        Ok(FileOpResponse::done(path))
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Ekspor tema dibatalkan: {e}")))?
}

/// Impor file tema — atomic: seluruh isi divalidasi dulu; bila ada
/// yang tidak valid, tidak ada yang ditulis. Mengembalikan settings
/// baru (persis Electron).
#[tauri::command]
pub async fn import_theme(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<ImportThemeResponse, CommandError> {
    let state = state.inner().clone();
    let user_data_dir = state.user_data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "importTheme");
        let Some(path) = open_dialog(&app, title, "JSON", "json") else {
            return Ok(ImportThemeResponse {
                ok: false,
                errors: None,
                settings: None,
                path: None,
            });
        };
        let parsed = match read_json_file(&path)? {
            Some(v) => v,
            None => {
                audit(
                    &user_data_dir,
                    AuditEvent::ThemeImportFailed,
                    &json!({ "reason": "invalid_json" }),
                );
                return Ok(ImportThemeResponse {
                    ok: false,
                    errors: Some(vec!["theme.invalidJson".to_string()]),
                    settings: None,
                    path: None,
                });
            }
        };
        let theme = match validate_theme_file(&parsed) {
            Ok(t) => t,
            Err(codes) => {
                audit(
                    &user_data_dir,
                    AuditEvent::ThemeImportFailed,
                    &json!({ "reason": "validation", "errors": codes.len() }),
                );
                return Ok(ImportThemeResponse {
                    ok: false,
                    errors: Some(codes),
                    settings: None,
                    path: None,
                });
            }
        };
        let mut current = lock_or_recover(&state.settings).clone();
        current.theme = theme.theme;
        current.accent = theme.accent;
        current.panel_themes = theme.panel_themes;
        current.high_contrast = theme.high_contrast;
        current.font_size = theme.font_size;
        let saved = core_save_settings(
            &user_data_dir,
            &serde_json::to_value(&current).unwrap_or(serde_json::Value::Null),
        )
        .map_err(map_settings_error)?;
        *lock_or_recover(&state.language) = saved.language.clone();
        *lock_or_recover(&state.settings) = saved.clone();
        audit(
            &user_data_dir,
            AuditEvent::ThemeImported,
            &json!({ "theme": theme_audit_value(&saved.theme), "accent": accent_audit_value(&saved.accent) }),
        );
        Ok(ImportThemeResponse {
            ok: true,
            errors: None,
            settings: Some(saved),
            path: Some(path.to_string_lossy().into_owned()),
        })
    })
    .await
    .map_err(|e| CommandError::raw("theme.importFailed", format!("Impor tema dibatalkan: {e}")))?
}

/// Ekspor draf laporan ke file (Markdown atau PDF). PDF dirender
/// core `render_report_pdf` (printpdf — BUKAN setara printToPDF
/// Chromium; lihat README § T8).
#[tauri::command]
pub async fn export_report(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    payload: serde_json::Value,
) -> Result<FileOpResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let obj = payload.as_object().ok_or_else(|| {
            CommandError::coded("report.invalidArgs", "export-report: argumen tidak valid.")
        })?;
        let markdown = match obj.get("markdown").and_then(|v| v.as_str()) {
            Some(m) => m.to_string(),
            None => {
                return Err(CommandError::coded(
                    "report.invalidLength",
                    "Laporan tidak valid (50–100.000 karakter).",
                ))
            }
        };
        if markdown.trim().chars().count() < 50 || markdown.chars().count() > 100_000 {
            return Err(CommandError::coded(
                "report.invalidLength",
                "Laporan tidak valid (50–100.000 karakter).",
            ));
        }
        let format = obj.get("format").and_then(|v| v.as_str()).unwrap_or("");
        if format != "md" && format != "pdf" {
            return Err(CommandError::coded(
                "report.invalidFormat",
                "export-report: format harus \"md\" atau \"pdf\".",
            ));
        }
        let title = match obj.get("title").and_then(|v| v.as_str()) {
            Some(t) if !t.trim().is_empty() => t.to_string(),
            _ => "Laporan Bug Bounty".to_string(),
        };
        let base_name = sanitize_export_filename(&title);
        let lang = lock_or_recover(&state.language).clone();
        let dialog_key = if format == "pdf" {
            "exportReportPdf"
        } else {
            "exportReportMd"
        };
        let title_text = dialog_title(&lang, dialog_key);
        let (filter_name, extension) = if format == "pdf" {
            ("PDF", "pdf")
        } else {
            ("Markdown", "md")
        };
        let file_name = format!("{base_name}.{format}");
        let Some(path) = save_dialog(&app, title_text, &file_name, filter_name, extension) else {
            return Ok(FileOpResponse::cancelled());
        };
        if format == "pdf" {
            let pdf = render_report_pdf(&markdown, &title).map_err(map_tool_error)?;
            std::fs::write(&path, pdf).map_err(|e| {
                CommandError::raw("files.ioFailed", format!("Gagal menulis file: {e}"))
            })?;
        } else {
            // `writeMarkdownFile` Electron: markdown + newline bila
            // belum diakhiri newline.
            let text = if markdown.ends_with('\n') {
                markdown.clone()
            } else {
                format!("{markdown}\n")
            };
            write_text_file(&path, &text)?;
        }
        audit(
            &state.user_data_dir,
            AuditEvent::ReportExported,
            &json!({ "format": format, "length": markdown.chars().count() }),
        );
        Ok(FileOpResponse::done(path))
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Ekspor laporan dibatalkan: {e}")))?
}

/// Pilih lampiran lewat dialog sistem (multi-file). File yang
/// terlalu besar / bukan file dilaporkan di `skipped`, bukan error;
/// bila lebih dari 5 file, kelebihan masuk `skipped` — persis
/// Electron.
#[tauri::command]
pub async fn pick_attachments(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<PickAttachmentsResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "pickAttachments");
        let Some(paths) = app.dialog().file().set_title(title).blocking_pick_files() else {
            return Ok(PickAttachmentsResponse {
                ok: false,
                cancelled: Some(true),
                files: vec![],
                skipped: vec![],
            });
        };
        let mut files: Vec<PickedAttachment> = Vec::new();
        let mut skipped: Vec<SkippedAttachment> = Vec::new();
        for p in paths {
            let Some(path) = p.as_path() else {
                skipped.push(SkippedAttachment {
                    name: p.to_string(),
                    reason: attachment_reason_not_a_file(&lang),
                });
                continue;
            };
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            match std::fs::metadata(path) {
                Ok(meta) if meta.is_file() => {
                    if meta.len() > MAX_ATTACHMENT_BYTES as u64 {
                        skipped.push(SkippedAttachment {
                            name,
                            reason: attachment_reason_too_big(
                                &lang,
                                MAX_ATTACHMENT_BYTES / 1_048_576,
                            ),
                        });
                    } else {
                        files.push(PickedAttachment {
                            path: path.to_string_lossy().into_owned(),
                            name,
                            size: meta.len(),
                        });
                    }
                }
                _ => skipped.push(SkippedAttachment {
                    name,
                    reason: attachment_reason_not_a_file(&lang),
                }),
            }
        }
        if files.len() > MAX_ATTACHMENTS {
            let extra = files.split_off(MAX_ATTACHMENTS);
            for f in extra {
                skipped.push(SkippedAttachment {
                    name: f.name,
                    reason: attachment_reason_over_limit(&lang, MAX_ATTACHMENTS),
                });
            }
        }
        Ok(PickAttachmentsResponse {
            ok: true,
            cancelled: None,
            files,
            skipped,
        })
    })
    .await
    .map_err(|e| CommandError::raw("files.ioFailed", format!("Pilih lampiran dibatalkan: {e}")))?
}

/// Info audit log — jumlah baris + rentang waktu + baris mentah yang
/// tidak bisa diparse (`skipped`).
#[tauri::command]
pub fn get_audit_log_info(
    state: State<'_, Arc<AppState>>,
) -> Result<AuditLogInfoResponse, CommandError> {
    let read = read_audit_log(&state.user_data_dir).map_err(map_tool_error)?;
    let info = audit_log_info(&read.parsed);
    Ok(AuditLogInfoResponse {
        lines: info.lines,
        first_ts: info.first_ts,
        last_ts: info.last_ts,
        skipped: read.lines.len() - read.parsed.len(),
    })
}

/// Ekspor audit log ke file (JSONL/CSV). Menyalin isi log apa adanya;
/// mengekspor tidak menghapus atau mengubah log.
#[tauri::command]
pub async fn export_audit_log(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    format: String,
) -> Result<ExportAuditLogResponse, CommandError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Electron: format selain 'csv' → 'jsonl'.
        let fmt = if format == "csv" {
            AuditExportFormat::Csv
        } else {
            AuditExportFormat::Jsonl
        };
        let fmt_str = if fmt == AuditExportFormat::Csv {
            "csv"
        } else {
            "jsonl"
        };
        let read = read_audit_log(&state.user_data_dir).map_err(map_tool_error)?;
        let content = audit_log_to_format(&read.parsed, fmt);
        let lang = lock_or_recover(&state.language).clone();
        let title = dialog_title(&lang, "exportAuditLog");
        let (filter_name, extension) = if fmt == AuditExportFormat::Csv {
            ("CSV", "csv")
        } else {
            ("JSON Lines", "jsonl")
        };
        let Some(path) = save_dialog(
            &app,
            title,
            &audit_log_filename(Local::now(), fmt),
            filter_name,
            extension,
        ) else {
            return Ok(ExportAuditLogResponse {
                ok: false,
                cancelled: Some(true),
                path: None,
                lines: None,
                skipped: None,
            });
        };
        write_text_file(&path, &content)?;
        let skipped = read.lines.len() - read.parsed.len();
        audit(
            &state.user_data_dir,
            AuditEvent::AuditExported,
            &json!({ "format": fmt_str, "lines": read.parsed.len(), "skipped": skipped }),
        );
        Ok(ExportAuditLogResponse {
            ok: true,
            cancelled: None,
            path: Some(path.to_string_lossy().into_owned()),
            lines: Some(read.parsed.len()),
            skipped: Some(skipped),
        })
    })
    .await
    .map_err(|e| {
        CommandError::raw(
            "files.ioFailed",
            format!("Ekspor audit log dibatalkan: {e}"),
        )
    })?
}
