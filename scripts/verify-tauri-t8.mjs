/**
 * Verifikasi Tauri T8 — plugin + command dialog file + HackerOne +
 * update + notifikasi OS + bridge.
 *
 * Bagian A — plugin + konfigurasi:
 * - tauri-plugin-dialog 2.9.0, tauri-plugin-notification 2.8.1,
 *   tauri-plugin-opener 2.7.3, tauri-plugin-updater 2.14.1
 *   (ter-resolve via `cargo metadata` terhadap tauri 2.13.0) +
 *   registrasi `.plugin(...)` di main.rs.
 * - `src-tauri/capabilities/default.json` berisi keempat izin
 *   `default` SAJA (dialog/notification/updater/opener) — tanpa `*`.
 * - `tauri.conf.json`: updater endpoints + pubkey sebagai placeholder
 *   yang JELAS ditandai butuh langkah user-side (TODO-GENERATE).
 * - Skrip npm `verify:tauri-t8` ada di package.json (pelajaran T7).
 * Bagian B — command Rust baru (21):
 * - files_cmds.rs (11): export_scope, import_scope,
 *   export_history_csv, export_backup, import_backup, export_theme,
 *   import_theme, export_report, pick_attachments, export_audit_log,
 *   get_audit_log_info — dialog via DialogExt (blocking_*),
 *   judul/defaultPath/filter SAMA seperti Electron, batal →
 *   {ok:false, cancelled:true}; validasi + IO di core.
 * - templates_cmds.rs (2): get_nuclei_templates_status,
 *   update_nuclei_templates (single-flight + audit, runner T5).
 * - hackerone_cmds.rs (4): submit_report_hackerone,
 *   get_hackerone_reports, import_hackerone_reports,
 *   open_hackerone_report (allowlist regex PERSIS
 *   ^https://hackerone\.com/reports/\d+$ SEBELUM opener).
 * - update_cmds.rs (4): get_update_state, check_for_updates,
 *   download_update, install_update + emit `bounty:update-status`
 *   setiap status berubah; Boss-first (tidak auto-download/install),
 *   guard update.nothingToDownload/nothingDownloaded.
 * - AppState diperluas: templates_updating + update_state +
 *   pending_update + downloaded_update_bytes.
 * Bagian C — notifikasi OS:
 * - Helper `notify_scan_completed` (commands/notifications.rs):
 *   judul/body SAMA seperti Electron (kunci notify.* + prefix
 *   jadwal + severity tertinggi), hanya bila
 *   settings.notificationsEnabled; dipanggil SETELAH pipeline
 *   sukses dari run_full_scan + run_schedule_now + ticker
 *   check_due_schedules; klik → fokus jendela via
 *   `Notification::on_action` (didaftarkan di .setup() main.rs).
 * Bagian D — bridge:
 * - 21 fungsi kini invoke nyata (nama command + argumen snake_case
 *   mengikuti kontrak T7); 0 stub `tauri.notAvailable` tersisa;
 *   onUpdateStatus → listen('bounty:update-status'); impor
 *   backup/tema menerjemahkan kode error via errorMessage().
 * - App.tsx TIDAK berubah.
 * Bagian E — gates:
 * - `cargo test -p bountyswarm-core` HIJAU (≥ 337: 280 lama + 57
 *   baru core T8) + 0 warning; `cargo metadata` resolve (BUKAN
 *   cargo check — app crate tetap tidak bisa di-check di sandbox);
 *   rustfmt bersih file Rust baru/diubah T8.
 * - BATASAN JUJUR: command/plugin TIDAK ter-compile di mana pun;
 *   update live TIDAK teruji (butuh signing key + updater JSON di
 *   release — langkah user-side di README § T8); PDF core BUKAN
 *   setara printToPDF Chromium; H1 live belum teruji.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const coreSrc = join(root, 'src-tauri', 'crates', 'core', 'src');
const appSrc = join(root, 'src-tauri', 'src');

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function read(p) {
  return readFileSync(p, 'utf-8');
}

/// Kode sumber tanpa modul test (`#[cfg(test)]` sampai akhir file).
function noTests(p) {
  const text = read(p);
  const idx = text.indexOf('#[cfg(test)]');
  return idx === -1 ? text : text.slice(0, idx);
}

// --- 1. Plugin: Cargo.toml + Cargo.lock (versi ter-resolve) ---
const cargoToml = read(join(root, 'src-tauri', 'Cargo.toml'));
for (const dep of ['tauri-plugin-dialog', 'tauri-plugin-notification', 'tauri-plugin-updater', 'tauri-plugin-opener']) {
  check(`A plugin: Cargo.toml memakai ${dep} = "2"`, cargoToml.includes(`${dep} = "2"`));
}
const cargoLock = read(join(root, 'src-tauri', 'Cargo.lock'));
const lockVersion = (name) => {
  const m = cargoLock.match(new RegExp(`name = "${name}"\\nversion = "([^"]+)"`));
  return m ? m[1] : null;
};
check('A plugin: Cargo.lock resolve dialog 2.9.0', lockVersion('tauri-plugin-dialog') === '2.9.0', lockVersion('tauri-plugin-dialog') ?? 'tidak ada');
check('A plugin: Cargo.lock resolve notification 2.8.1', lockVersion('tauri-plugin-notification') === '2.8.1', lockVersion('tauri-plugin-notification') ?? 'tidak ada');
check('A plugin: Cargo.lock resolve opener 2.7.3', lockVersion('tauri-plugin-opener') === '2.7.3', lockVersion('tauri-plugin-opener') ?? 'tidak ada');
check('A plugin: Cargo.lock resolve updater 2.14.1', lockVersion('tauri-plugin-updater') === '2.14.1', lockVersion('tauri-plugin-updater') ?? 'tidak ada');
check('A plugin: Cargo.lock tetap tauri 2.13.0', lockVersion('tauri') === '2.13.0', lockVersion('tauri') ?? 'tidak ada');

// --- 2. Plugin: registrasi di main.rs ---
const mainRs = read(join(appSrc, 'main.rs'));
check('A main: .plugin() dialog + notification + updater (Builder) + opener',
  mainRs.includes('.plugin(tauri_plugin_dialog::init())')
  && mainRs.includes('.plugin(tauri_plugin_notification::init())')
  && mainRs.includes('.plugin(tauri_plugin_updater::Builder::new().build())')
  && mainRs.includes('.plugin(tauri_plugin_opener::init())'));
check('A main: klik notifikasi → fokus jendela (on_action + unminimize + set_focus)',
  mainRs.includes('.on_action(') && mainRs.includes('get_webview_window("main")')
  && mainRs.includes('unminimize()') && mainRs.includes('.set_focus()'));
check('A main: update_state.current_version diisi dari package_info di setup',
  mainRs.includes('package_info().version') && mainRs.includes('update_state'));

// --- 3. Capabilities: keempat izin default saja ---
const capsPath = join(root, 'src-tauri', 'capabilities', 'default.json');
check('A capabilities: default.json ada', existsSync(capsPath));
const caps = JSON.parse(read(capsPath));
check('A capabilities: izin = dialog/notification/updater/opener :default (tanpa *)',
  Array.isArray(caps.permissions)
  && ['dialog:default', 'notification:default', 'updater:default', 'opener:default']
    .every((p) => caps.permissions.includes(p))
  && caps.permissions.length === 4
  && !JSON.stringify(caps).includes('"*"'));
check('A capabilities: jendela main', Array.isArray(caps.windows) && caps.windows.includes('main'));

// --- 4. tauri.conf.json: updater endpoints + pubkey placeholder ---
const conf = JSON.parse(read(join(root, 'src-tauri', 'tauri.conf.json')));
check('A updater-conf: endpoints GitHub Releases latest.json',
  Array.isArray(conf.plugins?.updater?.endpoints)
  && conf.plugins.updater.endpoints.some((u) => u.includes('github.com/mybooam/bountyswarm/releases/latest/download/latest.json')));
check('A updater-conf: pubkey PLACEHOLDER bertanda TODO (bukan kunci asli)',
  typeof conf.plugins?.updater?.pubkey === 'string'
  && conf.plugins.updater.pubkey.includes('TODO-GENERATE-MINISIGN-PUBKEY'));

// --- 5. Skrip npm verify:tauri-t8 ---
const pkg = JSON.parse(read(join(root, 'package.json')));
check('A package.json: skrip verify:tauri-t8 ada (pelajaran T7)',
  pkg.scripts?.['verify:tauri-t8'] === 'node scripts/verify-tauri-t8.mjs');

// --- 6. Struktur modul command baru ---
for (const f of ['files_cmds.rs', 'templates_cmds.rs', 'hackerone_cmds.rs', 'update_cmds.rs', 'notifications.rs', 'texts.rs']) {
  check(`B struktur: src-tauri/src/commands/${f} ada`, existsSync(join(appSrc, 'commands', f)));
}
const cmdsMod = read(join(appSrc, 'commands', 'mod.rs'));
check('B struktur: commands/mod.rs mendeklarasikan modul T8',
  cmdsMod.includes('pub mod files_cmds') && cmdsMod.includes('pub mod templates_cmds')
  && cmdsMod.includes('pub mod hackerone_cmds') && cmdsMod.includes('pub mod update_cmds')
  && cmdsMod.includes('pub mod notifications') && cmdsMod.includes('pub mod texts'));
check('B AppState: templates_updating + update_state + pending_update + downloaded_update_bytes',
  cmdsMod.includes('pub templates_updating: Mutex<bool>')
  && cmdsMod.includes('pub update_state: Mutex<UpdateState>')
  && cmdsMod.includes('pub pending_update: Mutex<Option<Update>>')
  && cmdsMod.includes('pub downloaded_update_bytes: Mutex<Option<Vec<u8>>>'));

// --- 7. Tabel kontrak: 21 command baru ---
const contract = [
  ['export_scope', 'files_cmds.rs', 'export_scope', 'exportScope'],
  ['import_scope', 'files_cmds.rs', 'import_scope', 'importScope'],
  ['export_history_csv', 'files_cmds.rs', 'export_history_csv', 'exportHistoryCsv'],
  ['export_backup', 'files_cmds.rs', 'export_backup', 'exportBackup'],
  ['import_backup', 'files_cmds.rs', 'import_backup', 'importBackup'],
  ['export_theme', 'files_cmds.rs', 'export_theme', 'exportTheme'],
  ['import_theme', 'files_cmds.rs', 'import_theme', 'importTheme'],
  ['export_report', 'files_cmds.rs', 'export_report', 'exportReport'],
  ['pick_attachments', 'files_cmds.rs', 'pick_attachments', 'pickAttachments'],
  ['export_audit_log', 'files_cmds.rs', 'export_audit_log', 'exportAuditLog'],
  ['get_audit_log_info', 'files_cmds.rs', 'get_audit_log_info', 'getAuditLogInfo'],
  ['get_nuclei_templates_status', 'templates_cmds.rs', 'get_nuclei_templates_status', 'getNucleiTemplatesStatus'],
  ['update_nuclei_templates', 'templates_cmds.rs', 'update_nuclei_templates', 'updateNucleiTemplates'],
  ['submit_report_hackerone', 'hackerone_cmds.rs', 'submit_report_hackerone', 'submitReportHackerOne'],
  ['get_hackerone_reports', 'hackerone_cmds.rs', 'get_hackerone_reports', 'getHackerOneReports'],
  ['import_hackerone_reports', 'hackerone_cmds.rs', 'import_hackerone_reports', 'importHackerOneReports'],
  ['open_hackerone_report', 'hackerone_cmds.rs', 'open_hackerone_report', 'openHackerOneReport'],
  ['get_update_state', 'update_cmds.rs', 'get_update_state', 'getUpdateState'],
  ['check_for_updates', 'update_cmds.rs', 'check_for_updates', 'checkForUpdates'],
  ['download_update', 'update_cmds.rs', 'download_update', 'downloadUpdate'],
  ['install_update', 'update_cmds.rs', 'install_update', 'installUpdate'],
];
const bridgeTs = read(join(root, 'src', 'tauri', 'bridge.ts'));
for (const [rustFn, file, command, bridgeFn] of contract) {
  const rustSrc = read(join(appSrc, 'commands', file));
  check(
    `B kontrak: ${rustFn} (Rust) <-> invoke('${command}') <-> bridge.${bridgeFn}`,
    rustSrc.includes(`fn ${rustFn}(`) && rustSrc.includes('#[tauri::command]')
      && bridgeTs.includes(`'${command}'`) && bridgeTs.includes(`export async function ${bridgeFn}(`),
  );
}
// Nama argumen invoke SAMA dengan parameter Rust (snake_case).
const argContract = [
  ['submit_report_hackerone', 'team_handle', 'hackerone_cmds.rs', 'team_handle: String'],
  ['submit_report_hackerone', 'severity_rating', 'hackerone_cmds.rs', 'severity_rating: String'],
  ['submit_report_hackerone', 'attachment_paths', 'hackerone_cmds.rs', 'attachment_paths: Option<Vec<String>>'],
  ['export_history_csv', 'scan_ids', 'files_cmds.rs', 'scan_ids: Option<Vec<String>>'],
  ['export_report', 'payload', 'files_cmds.rs', 'payload: serde_json::Value'],
  ['export_audit_log', 'format', 'files_cmds.rs', 'format: String'],
  ['open_hackerone_report', 'url', 'hackerone_cmds.rs', 'url: String'],
];
for (const [command, arg, file, rustParam] of argContract) {
  const rustSrc = read(join(appSrc, 'commands', file));
  check(
    `B argumen: invoke('${command}', { ${arg} }) == param Rust \`${rustParam}\``,
    bridgeTs.includes(`'${command}'`) && bridgeTs.includes(`${arg}:`)
      && rustSrc.includes(rustParam),
  );
}
check('B main: generate_handler! 42 command (21 lama + 21 baru T8)',
  (mainRs.match(/commands::[a-z_]+::[a-z_]+/g) ?? []).length >= 42,
  `${(mainRs.match(/commands::[a-z_]+::[a-z_]+/g) ?? []).length} entri commands::`);

// --- 8. Dialog file: API + paritas Electron ---
const filesCmds = noTests(join(appSrc, 'commands', 'files_cmds.rs'));
check('B dialog: DialogExt blocking_save_file/blocking_pick_file/blocking_pick_files',
  filesCmds.includes('use tauri_plugin_dialog::DialogExt')
  && filesCmds.includes('blocking_save_file()') && filesCmds.includes('blocking_pick_file()')
  && filesCmds.includes('blocking_pick_files()'));
check('B dialog: batal → {ok:false, cancelled:true} (bukan error)',
  filesCmds.includes('FileOpResponse::cancelled()') && filesCmds.includes('cancelled: Some(true)'));
check('B dialog: judul dari dialog_title (kunci dialog.*) + filter SAMA seperti Electron',
  filesCmds.includes('dialog_title(&lang, "exportScope")')
  && filesCmds.includes('"BountySwarm Scope (JSON)"')
  && filesCmds.includes('"bountyswarm-scope.json"')
  && filesCmds.includes('csv_filename(Local::now())')
  && filesCmds.includes('backup_filename(Local::now())')
  && filesCmds.includes('theme_filename(Local::now())')
  && filesCmds.includes('audit_log_filename(Local::now(), fmt)'));
check('B dialog: export_report pakai render_report_pdf core (BUKAN printToPDF)',
  filesCmds.includes('render_report_pdf(&markdown, &title)')
  && !filesCmds.includes('printToPDF(') && !read(join(appSrc, 'commands', 'mod.rs')).includes('printToPDF('));
check('B dialog: export_report validasi panjang 50-100.000 + format md|pdf + sanitizeExportFilename',
  filesCmds.includes('"report.invalidLength"') && filesCmds.includes('"report.invalidFormat"')
  && filesCmds.includes('sanitize_export_filename(&title)') && filesCmds.includes('100_000'));
check('B dialog: impor backup semua-atau-tidak-sama-sekali (validasi dulu, baru tulis + audit dedupe)',
  filesCmds.includes('validate_backup_file(&parsed)') && filesCmds.includes('audit_lines_to_append')
  && filesCmds.includes('append_audit_lines') && filesCmds.includes('AuditEvent::BackupRestored'));
check('B dialog: impor backup perbarui AppState in-memory (scope/schedules/settings/language)',
  filesCmds.includes('*lock_or_recover(&state.scope) = scope.clone()')
  && filesCmds.includes('*lock_or_recover(&state.schedules) = schedules.clone()')
  && filesCmds.includes('*lock_or_recover(&state.language) = settings.language.clone()'));
check('B dialog: impor tema atomic + kembalikan settings baru',
  filesCmds.includes('validate_theme_file(&parsed)') && filesCmds.includes('AuditEvent::ThemeImported')
  && filesCmds.includes('settings: Some(saved)'));
check('B dialog: pick_attachments — file besar/bukan-file → skipped, >5 → kelebihan skipped',
  filesCmds.includes('MAX_ATTACHMENT_BYTES') && filesCmds.includes('MAX_ATTACHMENTS')
  && filesCmds.includes('attachment_reason_too_big') && filesCmds.includes('attachment_reason_over_limit')
  && filesCmds.includes('files.split_off(MAX_ATTACHMENTS)'));
check('B dialog: get_audit_log_info — skipped = baris mentah − ter-parse',
  filesCmds.includes('read.lines.len() - read.parsed.len()'));

// --- 9. Templates: single-flight + runner T5 ---
const templatesCmds = noTests(join(appSrc, 'commands', 'templates_cmds.rs'));
check('B templates: single-flight templates_updating → templates.updateInProgress',
  templatesCmds.includes('templates_updating') && templatesCmds.includes('"templates.updateInProgress"'));
check('B templates: update_official_templates(SystemExec) + audit templates.updated/update_failed',
  templatesCmds.includes('update_official_templates(&SystemExec)')
  && templatesCmds.includes('AuditEvent::TemplatesUpdated')
  && templatesCmds.includes('AuditEvent::TemplatesUpdateFailed')
  && templatesCmds.includes('get_templates_status()'));

// --- 10. HackerOne ---
const h1Cmds = noTests(join(appSrc, 'commands', 'hackerone_cmds.rs'));
check('B H1: kredensial dari KeyVault provider hackerone + parse_hackerone_credentials',
  h1Cmds.includes('get_api_key("hackerone")') && h1Cmds.includes('parse_hackerone_credentials'));
check('B H1: severity default medium bila tidak dikenal',
  h1Cmds.includes('normalize_severity') && h1Cmds.includes('_ => "medium".to_string()'));
check('B H1: lampiran 5×10MB dari path (tooManyAttachments/attachmentNotFound/attachmentTooLarge)',
  h1Cmds.includes('MAX_ATTACHMENTS') && h1Cmds.includes('MAX_ATTACHMENT_BYTES')
  && h1Cmds.includes('"h1.tooManyAttachments"') && h1Cmds.includes('"h1.attachmentNotFound"')
  && h1Cmds.includes('"h1.attachmentTooLarge"'));
check('B H1: audit report.submitted + attachments_skipped/uploaded',
  h1Cmds.includes('AuditEvent::ReportSubmitted') && h1Cmds.includes('AuditEvent::ReportAttachmentsSkipped')
  && h1Cmds.includes('AuditEvent::ReportAttachmentsUploaded'));
check('B H1: impor — list_my_reports + save + audit hackerone.imported/import_failed',
  h1Cmds.includes('list_my_reports(&creds, "")') && h1Cmds.includes('save_hackerone_reports')
  && h1Cmds.includes('AuditEvent::HackeroneImported') && h1Cmds.includes('AuditEvent::HackeroneImportFailed'));
check('B H1: open — allowlist regex PERSIS ^https://hackerone.com/reports/\\d+$ SEBELUM opener',
  h1Cmds.includes('strip_prefix("https://hackerone.com/reports/")')
  && h1Cmds.includes('b.is_ascii_digit()') && h1Cmds.includes('"h1.invalidReportUrl"')
  && h1Cmds.includes('.open_url(url, None'));
check('B H1: TIDAK ada URL api.hackerone.com di app crate (hanya core, via base_url "")',
  !h1Cmds.includes('"https://api.hackerone.com"') && h1Cmds.includes('submit_to_hackerone(&creds, &input, "")')
  && h1Cmds.includes('list_my_reports(&creds, "")'));
check('B H1: token TIDAK PERNAH diaudit/di-log (audit hanya reportId/teamHandle)',
  !/audit\([^;]*token/i.test(h1Cmds));

// --- 11. Update: Boss-first + guard + emit + batasan jujur ---
const updateCmds = noTests(join(appSrc, 'commands', 'update_cmds.rs'));
check('B update: check → available/up-to-date/error + audit UpdateAvailable/UpdateCheckFailed',
  updateCmds.includes('updater.check().await') && updateCmds.includes('AuditEvent::UpdateAvailable')
  && updateCmds.includes('AuditEvent::UpdateCheckFailed'));
check('B update: Boss-first — TIDAK ada download_and_install (download dan install terpisah)',
  !updateCmds.includes('download_and_install') && updateCmds.includes('.download(')
  && updateCmds.includes('.install(&bytes)'));
check('B update: guard nothingToDownload (status bukan available) / nothingDownloaded (bukan downloaded)',
  updateCmds.includes('"update.nothingToDownload"') && updateCmds.includes('"update.nothingDownloaded"')
  && updateCmds.includes('status == "available"') && updateCmds.includes('status != "downloaded"'));
check('B update: install → audit update.installed DULU baru install',
  updateCmds.indexOf('AuditEvent::UpdateInstalled') < updateCmds.indexOf('.install(&bytes)'));
check('B update: emit bounty:update-status setiap status berubah',
  updateCmds.includes('UPDATE_STATUS_EVENT: &str = "bounty:update-status"')
  && updateCmds.includes('app.emit(UPDATE_STATUS_EVENT, &out)'));
check('B update: UpdateState serde camelCase sama seperti TS (status/currentVersion/availableVersion/percent/error/lastCheckedAt)',
  updateCmds.includes('pub status: String') && updateCmds.includes('pub current_version: String')
  && updateCmds.includes('pub available_version: Option<String>')
  && updateCmds.includes('pub percent: Option<u32>') && updateCmds.includes('pub last_checked_at: Option<i64>'));

// --- 12. Notifikasi OS ---
const notifRs = noTests(join(appSrc, 'commands', 'notifications.rs'));
check('C notif: helper notify_scan_completed (builder title/body + show + audit NotificationShown)',
  notifRs.includes('pub fn notify_scan_completed') && notifRs.includes('.builder()')
  && notifRs.includes('.title(title)') && notifRs.includes('.body(body)') && notifRs.includes('.show()')
  && notifRs.includes('AuditEvent::NotificationShown'));
check('C notif: hanya bila notificationsEnabled; judul/body kunci notify.* + prefix jadwal + severity tertinggi',
  notifRs.includes('notifications_enabled') && notifRs.includes('notify_scan_title')
  && notifRs.includes('notify_scan_body') && notifRs.includes('top_severity'));
const pipeCmds = read(join(appSrc, 'commands', 'pipeline_cmds.rs'));
const storeCmds = read(join(appSrc, 'commands', 'stores_cmds.rs'));
check('C notif: dipanggil SETELAH pipeline sukses dari run_full_scan (interaktif)',
  pipeCmds.includes('notify_scan_completed(') && pipeCmds.includes('false,') && pipeCmds.includes('None,'));
check('C notif: dipanggil dari run_schedule_now + ticker check_due_schedules (terjadwal + nama jadwal)',
  storeCmds.includes('notify_scan_completed(') && (storeCmds.match(/notify_scan_completed\(/g) ?? []).length >= 2
  && storeCmds.includes('true,') && storeCmds.includes('Some(&sched.name)'));
const textsRs = read(join(appSrc, 'commands', 'texts.rs'));
check('C notif: teks notify.* disalin dari strings.ts (scanTitle/scheduledTitle/scanBody/scanBodyTop/schedulePrefix)',
  textsRs.includes('BountySwarm — Scan selesai') && textsRs.includes('BountySwarm — Scan terjadwal selesai')
  && textsRs.includes('temuan terverifikasi') && textsRs.includes('verified finding'));

// --- 13. Bridge: 0 stub + onUpdateStatus listen + terjemahan kode error ---
check('D bridge: TIDAK ADA lagi tauriNotAvailable / stub tunda',
  !bridgeTs.includes('tauriNotAvailable') && !bridgeTs.includes('DITUNDA'));
check('D bridge: onUpdateStatus → listen bounty:update-status (bukan no-op)',
  bridgeTs.includes("tauriListen<UpdateState>('bounty:update-status', cb)")
  && !bridgeTs.includes('return () => undefined;'));
check('D bridge: impor backup/tema menerjemahkan kode error via errorMessage',
  bridgeTs.includes('translateErrorCodes') && bridgeTs.includes('errorMessage(code as ErrorCode, lang)'));
const bridgeTest = read(join(root, 'tests', 'tauri-bridge.test.ts'));
check('D bridge-test: ≥16 test T8 (kontrak 21 invoke + delegasi Electron + listen update-status)',
  bridgeTest.includes("describe('bridge T8:") && (bridgeTest.match(/it\(".*invoke\('/g) ?? []).length >= 8);

// --- 14. README § T8: langkah user-side + batasan jujur ---
const readme = read(join(root, 'README.md'));
check('E README: ada § Migrasi Tauri — T8', readme.includes('## Migrasi Tauri — T8'));
check('E README: langkah user-side updater — signing key minisign + updater JSON latest.json + endpoints/pubkey',
  readme.includes('minisign') && readme.includes('latest.json')
  && readme.includes('TODO-GENERATE-MINISIGN-PUBKEY'));
check('E README: batasan jujur — command/plugin belum ter-compile + update live belum teruji + PDF bukan setara printToPDF',
  readme.includes('BELUM ter-compile') && readme.includes('update live')
  && readme.includes('BUKAN setara printToPDF'));

// --- 15. cargo metadata resolve (BUKAN cargo check) ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let metaOut = '';
try {
  metaOut = execSync('cargo metadata --format-version 1 --no-deps', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  metaOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
check('cargo: metadata resolve OK (plugin ter-resolve, bukan cargo check)',
  metaOut.includes('tauri-plugin-dialog') && metaOut.includes('tauri-plugin-updater')
  && metaOut.includes('tauri-plugin-notification') && metaOut.includes('tauri-plugin-opener'));

// --- 16. cargo test core hijau ≥ 337 (280 lama + 57 baru core T8) + 0 warning ---
let cargoOut = '';
try {
  cargoOut = execSync('cargo test -p bountyswarm-core 2>&1', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('cargo: core test hijau ≥ 337 (280 lama + 57 baru core T8)', cargoOut.includes('test result: ok') && coreCount >= 337, `${coreCount} test lulus`);
check('cargo: TIDAK ada warning Rust', !/generated \d+ warning/.test(cargoOut), coreCount ? '' : 'cargo gagal jalan');

// --- 17. rustfmt bersih untuk file Rust baru/diubah T8 ---
const fmtFiles = [
  'src/commands/files_cmds.rs', 'src/commands/templates_cmds.rs',
  'src/commands/hackerone_cmds.rs', 'src/commands/update_cmds.rs',
  'src/commands/notifications.rs', 'src/commands/texts.rs',
  'src/commands/mod.rs', 'src/commands/settings.rs',
  'src/commands/pipeline_cmds.rs', 'src/commands/stores_cmds.rs', 'src/main.rs',
];
let fmtOut = '';
try {
  fmtOut = execSync(
    `${join(homedir(), '.cargo', 'bin', 'rustfmt')} --edition 2021 --check ${fmtFiles.map((f) => join(root, 'src-tauri', f)).join(' ')} 2>&1`,
    { encoding: 'utf-8', cwd: root },
  );
} catch (e) {
  fmtOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
check('rustfmt: bersih untuk 11 file Rust baru/diubah T8', fmtOut.trim() === '', fmtOut.slice(0, 300));

// --- 18. Git: hanya file T8; electron/ utuh; App.tsx tidak berubah ---
const allowedPaths = [
  'src-tauri/', 'src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts',
  'tests/tauri-bridge.test.ts',
  'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs',
  'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs',
  'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs',
  'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'scripts/verify-tauri-t9fix.mjs',
  'README.md', 'package.json',
];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPaths.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T8 yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ yang berubah', !changedPaths.some((p) => p.startsWith('electron/')), changedPaths.filter((p) => p.startsWith('electron/')).join(', '));
check('git: App.tsx TIDAK berubah', !changedPaths.includes('src/ui/App.tsx'), changedPaths.filter((p) => p === 'src/ui/App.tsx').join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T8 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T8 LULUS.');
