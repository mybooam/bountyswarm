//! Notifikasi OS — port notifikasi selesai full-scan di
//! `electron/main.ts` (Fase 9) ke plugin
//! `tauri-plugin-notification` (Fase T8).
//!
//! Judul/body SAMA seperti Electron — kunci i18n
//! `notify.scanTitle` / `notify.scheduledTitle` + `scanBody` +
//! `scanBodyTop`, termasuk prefix jadwal (`notify.schedulePrefix`).
//! Ditampilkan hanya bila `settings.notificationsEnabled`.
//!
//! Klik notifikasi → fokus jendela: plugin 2.8.1 mendukungnya
//! lewat `Notification::on_action` (handler didaftarkan sekali di
//! `.setup()` main.rs — tap pada notifikasi dilaporkan ke handler
//! itu). Notifikasi TIDAK di core (keputusan T6): plugin Tauri
//! hanya bisa dipakai dari app crate.
//!
//! Gagal tampil (OS tidak mendukung, dsb.) bersifat best-effort:
//! scan tetap berhasil, tidak ada error ke pemanggil — sama
//! seperti guard `Notification.isSupported()` di Electron.

use std::sync::Arc;

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::pipeline::SlimFinding;
use serde_json::json;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use super::texts::{notify_scan_body, notify_scan_title};
use super::{lock_or_recover, AppState};

/// Severity tertinggi di antara temuan — urutan sama seperti
/// Electron (`['critical', 'high', 'medium', 'low', 'info']`).
fn top_severity(findings: &[SlimFinding]) -> Option<&'static str> {
    const ORDER: [&str; 5] = ["critical", "high", "medium", "low", "info"];
    findings
        .iter()
        .map(|f| f.severity.as_str())
        .min_by_key(|s| ORDER.iter().position(|o| o == s).unwrap_or(ORDER.len()))
}

/// Tampilkan notifikasi "scan selesai" bila diaktifkan di
/// pengaturan. `scheduled` + `schedule_name` diisi untuk run
/// terjadwal (judul terjadwal + prefix nama jadwal); untuk run
/// interaktif keduanya kosong/`None`.
///
/// Dipanggil SETELAH pipeline sukses dari `run_full_scan`
/// (interaktif), `run_schedule_now`, dan ticker terjadwal
/// (`check_due_schedules`).
pub fn notify_scan_completed(
    app: &AppHandle,
    state: &Arc<AppState>,
    target: &str,
    findings: &[SlimFinding],
    scheduled: bool,
    schedule_name: Option<&str>,
) {
    if !lock_or_recover(&state.settings).notifications_enabled {
        return;
    }
    let lang = lock_or_recover(&state.language).clone();
    let title = notify_scan_title(&lang, scheduled);
    let body = notify_scan_body(
        &lang,
        target,
        findings.len(),
        top_severity(findings),
        schedule_name,
    );
    match app.notification().builder().title(title).body(body).show() {
        Ok(()) => {
            audit(
                &state.user_data_dir,
                AuditEvent::NotificationShown,
                &json!({ "target": target, "findings": findings.len() }),
            );
        }
        Err(_) => {
            // Best-effort: OS tidak mendukung / gagal tampil —
            // scan tetap berhasil, tidak ada audit error.
        }
    }
}
