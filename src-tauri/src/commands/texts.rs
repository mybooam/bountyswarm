//! Teks UI berbahasa (id/en) yang dibutuhkan command Rust — salinan
//! string dari `src/i18n/strings.ts` untuk tempat yang tidak bisa
//! memakai katalog TS: judul dialog file sistem, alasan skip lampiran,
//! dan teks notifikasi OS.
//!
//! Command Rust tidak punya akses ke `t()` frontend; salinan ini
//! disengaja dan kecil (hanya kunci yang dipakai di sini). Bila teks
//! di `strings.ts` berubah, perbarui juga tabel di bawah ini.
//!
//! Bahasa aktif dibaca dari `AppState.language` ('id' | 'en') —
//! persis `currentLang` di Electron.

/// Apakah bahasa aktif Inggris (apa pun selain 'en' → Indonesia).
pub fn is_en(lang: &str) -> bool {
    lang == "en"
}

/// Judul dialog file — kunci `dialog.*` di `strings.ts`.
pub fn dialog_title(lang: &str, key: &str) -> &'static str {
    let en = is_en(lang);
    match (key, en) {
        ("exportScope", false) => "Ekspor Scope Program",
        ("exportScope", true) => "Export Program Scope",
        ("importScope", false) => "Impor Scope Program",
        ("importScope", true) => "Import Program Scope",
        ("pickAttachments", false) => "Pilih Lampiran Laporan",
        ("pickAttachments", true) => "Choose Report Attachments",
        ("exportReportPdf", false) => "Ekspor Laporan (PDF)",
        ("exportReportPdf", true) => "Export Report (PDF)",
        ("exportReportMd", false) => "Ekspor Laporan (Markdown)",
        ("exportReportMd", true) => "Export Report (Markdown)",
        ("exportHistoryCsv", false) => "Ekspor Riwayat Scan (CSV)",
        ("exportHistoryCsv", true) => "Export Scan History (CSV)",
        ("exportBackup", false) => "Cadangkan Data BountySwarm",
        ("exportBackup", true) => "Back Up BountySwarm Data",
        ("exportAuditLog", false) => "Ekspor Audit Log BountySwarm",
        ("exportAuditLog", true) => "Export BountySwarm Audit Log",
        ("importBackup", false) => "Pulihkan Data BountySwarm",
        ("importBackup", true) => "Restore BountySwarm Data",
        ("exportTheme", false) => "Ekspor Tema BountySwarm",
        ("exportTheme", true) => "Export BountySwarm Theme",
        ("importTheme", false) => "Impor Tema BountySwarm",
        ("importTheme", true) => "Import BountySwarm Theme",
        _ => "BountySwarm",
    }
}

/// Alasan skip lampiran — kunci `main.attachment*` di `strings.ts`.
pub fn attachment_reason_not_a_file(lang: &str) -> String {
    if is_en(lang) {
        "not a file".to_string()
    } else {
        "bukan file".to_string()
    }
}

pub fn attachment_reason_too_big(lang: &str, max_mb: usize) -> String {
    if is_en(lang) {
        format!("over {max_mb} MB")
    } else {
        format!("lebih dari {max_mb} MB")
    }
}

pub fn attachment_reason_over_limit(lang: &str, max: usize) -> String {
    if is_en(lang) {
        format!("over the {max} attachment limit")
    } else {
        format!("melebihi batas {max} lampiran")
    }
}

/// Judul notifikasi scan selesai — kunci `notify.scanTitle` /
/// `notify.scheduledTitle` di `strings.ts`.
pub fn notify_scan_title(lang: &str, scheduled: bool) -> &'static str {
    match (scheduled, is_en(lang)) {
        (true, false) => "BountySwarm — Scan terjadwal selesai",
        (true, true) => "BountySwarm — Scheduled scan finished",
        (false, false) => "BountySwarm — Scan selesai",
        (false, true) => "BountySwarm — Scan finished",
    }
}

/// Isi notifikasi scan selesai — kunci `notify.schedulePrefix` /
/// `notify.scanBody` / `notify.scanBodyTop` di `strings.ts`, plus
/// titik di akhir — persis rangkaian Electron (`main.ts`).
/// `top` = severity tertinggi ('critical' | 'high' | ...), bila ada.
pub fn notify_scan_body(
    lang: &str,
    target: &str,
    findings: usize,
    top: Option<&str>,
    schedule_name: Option<&str>,
) -> String {
    let en = is_en(lang);
    let mut body = String::new();
    if let Some(name) = schedule_name {
        if en {
            body.push_str(&format!("{name}: "));
        } else {
            body.push_str(&format!("{name}: "));
        }
    }
    if en {
        if findings == 1 {
            body.push_str(&format!("{target}: 1 verified finding"));
        } else {
            body.push_str(&format!("{target}: {findings} verified findings"));
        }
    } else {
        body.push_str(&format!("{target}: {findings} temuan terverifikasi"));
    }
    if let Some(top) = top {
        if en {
            body.push_str(&format!(" (highest: {top})"));
        } else {
            body.push_str(&format!(" (tertinggi: {top})"));
        }
    }
    body.push('.');
    body
}
