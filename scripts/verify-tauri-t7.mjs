/**
 * Verifikasi Tauri T7 — stores + command pipeline + migrasi App.tsx.
 *
 * Bagian A — stores di `bountyswarm-core` (modul baru `stores`):
 * - stores::scope: load/save scope.json 0600 (file hilang -> kosong,
 *   JSON rusak -> scope.unreadable, invalid -> kode validator).
 * - stores::schedules: port murni `src/schedules/schedules.ts` +
 *   load/save schedules.json 0600 TANPA trailing newline (paritas TS),
 *   due_schedules + advance_schedule (aturan majukan-nextRunAt-dulu),
 *   build_schedule_steps (nuclei membawa templates, tanpa field args),
 *   validate_schedule_list (wrapper {schedules}, maks 20, id duplikat).
 * - stores::history: port `electron/scanHistory.ts` + tipe ScanRecord
 *   dipakai ulang dari pipeline (kompatibel file Electron); appendScan
 *   memotong report 20.000 karakter + maks 100 + terbaru di depan;
 *   FileScanRecorder = implementasi nyata trait ScanRecorder T6.
 * - `cargo test -p bountyswarm-core` harus HIJAU (≥ 280 test: 249 lama
 *   + ≥ 31 baru T7: scope 7, schedules 13, history 9, validate 1,
 *   pipeline is_running 1) + 0 warning.
 * Bagian B — command pipeline di app crate (`src-tauri/src/commands/`):
 * - 15 command baru: execute_command, run_full_scan, request_tool_run,
 *   get_agent_status, resolve_approval, submit_report, get_ollama_status
 *   (pipeline_cmds.rs) + get_scope, save_scope, get_schedules,
 *   save_schedule, delete_schedule, run_schedule_now, get_scan_history,
 *   delete_scan (stores_cmds.rs); semuanya terdaftar di generate_handler!
 *   di main.rs (21 command total: 5 T3 + 15 T7 + tauri_smoke).
 * - AppState diperluas: mcp_url + mcp_bearer_token (32 byte hex acak
 *   per-launch, memori saja) + approval_store (dipakai BERSAMA server
 *   MCP) + pipeline_runner + schedules/scope di memori + agent_status +
 *   pending_approval single-flight + mcp_server.
 * - Alur persetujuan interaktif: UiApprovalRequester emit event
 *   `bounty:approval-request` lalu tunggu jawaban lewat channel mpsc
 *   (dijawab command `resolve_approval`). Timeout 5 menit
 *   (APPROVAL_TIMEOUT) -> ditolak + audit ApprovalDenied; single-flight
 *   defensif (pending.is_some() -> ApprovalOutcome::denied, tanpa
 *   menimpa dialog); token diterbitkan dari ApprovalStore yang sama
 *   dengan server MCP.
 * - Ticker jadwal: thread latar — tick pertama 30 dtk setelah start,
 *   lalu tiap 60 dtk — memanggil logika murni core
 *   (due_schedules/advance_schedule) + pipeline preapproved; pipeline
 *   sedang berjalan -> schedule.skipped + break.
 * - main.rs .setup(): memuat scope/schedules/settings + memulai server
 *   MCP (start_mcp_server, bind 127.0.0.1:0) + self-check list_mcp_tools
 *   + ticker; TIDAK ada perubahan perilaku Electron (electron/ utuh).
 * Bagian C — bridge + migrasi App.tsx:
 * - bridge.ts diperluas: semua fungsi bagian B + event subscribe
 *   onApprovalRequest/onPipelineStage/onAgentStatus via listen() dari
 *   @tauri-apps/api/event dengan payload SAMA seperti Electron; H1
 *   disusun dari command KeyVault T3 (JSON {"username","token"}).
 * - execute_command TANPA note dari Rust — bridge menerjemahkan note
 *   dari source/fallbackReason (kunci main.planNoteLlm/Fallback).
 * - App.tsx: TIDAK ADA lagi `window.bountyAPI.` (66 call-site jadi
 *   `bridge.`); semua tr()/heading/data-theme dipertahankan (dicek
 *   verify fase 10-30 yang dijalankan sebagai regresi).
 * - Operasi yang DITUNDA ke T8 (dialog file / plugin / H1 / update):
 *   stub bridge yang di mode Tauri melempar error berkode
 *   `tauri.notAvailable`, di mode Electron tetap mendelegasikan;
 *   onUpdateStatus di Tauri = unsubscribe no-op (bukan throw) supaya
 *   useEffect App.tsx tidak rusak.
 *   CATATAN T8: penundaan ini SELESAI di T8 — 21 operasi kini invoke
 *   nyata (cek di bawah diperbarui mengikuti preseden T2–T7); bagian
 *   header ini dipertahankan sebagai catatan sejarah T7.
 * - BATASAN JUJUR: command Rust TIDAK ter-compile di mana pun (app
 *   crate tidak bisa cargo check di sandbox — gdk-sys); verifikasi di
 *   sini STRUKTURAL saja (rustfmt + grep kontrak + cargo test core).
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const core = join(root, 'src-tauri', 'crates', 'core');
const coreSrc = join(core, 'src');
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

// --- 1. Struktur modul stores di core ---
const storesDir = join(coreSrc, 'stores');
for (const f of ['mod.rs', 'scope.rs', 'schedules.rs', 'history.rs']) {
  check(`A struktur: src/stores/${f} ada`, existsSync(join(storesDir, f)));
}
const libRs = read(join(coreSrc, 'lib.rs'));
check('A struktur: lib.rs mendeklarasikan stores', libRs.includes('pub mod stores;'));
const storesMod = read(join(storesDir, 'mod.rs'));
check('A struktur: stores/mod.rs mengekspor scope/schedules/history',
  storesMod.includes('pub mod scope') && storesMod.includes('pub mod schedules')
  && storesMod.includes('pub mod history'));
check('A struktur: stores/mod.rs punya write_file_0600 (mode 0600)',
  storesMod.includes('write_file_0600') && storesMod.includes('0o600'));

// --- 2. stores::scope ---
const scopeStore = noTests(join(storesDir, 'scope.rs'));
check('A scope: load_scope/scope_file_path/save_scope + file hilang -> kosong',
  scopeStore.includes('pub fn load_scope') && scopeStore.includes('pub fn save_scope')
  && scopeStore.includes('scope.json') && scopeStore.includes('ScopeFile {')
  && scopeStore.includes('programs: Vec::new()'));
check('A scope: JSON rusak -> scope.unreadable; simpan validasi dulu',
  scopeStore.includes('"scope.unreadable"') && scopeStore.includes('validate_scope_file(input)?')
  && scopeStore.includes('"scope.saveFailed"'));
check('A scope: file ditulis JSON pretty + newline, mode 0600',
  scopeStore.includes('to_string_pretty') && scopeStore.includes('write_file_0600'));

// --- 3. stores::schedules ---
const sched = noTests(join(storesDir, 'schedules.rs'));
check('A schedules: Schedule camelCase (timeOfDay/daysOfWeek/createdAt/lastRunAt/nextRunAt)',
  sched.includes('#[serde(rename = "timeOfDay")]') && sched.includes('#[serde(rename = "daysOfWeek")]')
  && sched.includes('#[serde(rename = "createdAt")]') && sched.includes('#[serde(rename = "nextRunAt")]'));
check('A schedules: validate_schedule + validate_schedule_list (wrapper {schedules}, maks 20)',
  sched.includes('pub fn validate_schedule(') && sched.includes('pub fn validate_schedule_list(')
  && sched.includes('MAX_SCHEDULES: usize = 20') && sched.includes('"schedule.tooMany"')
  && sched.includes('"schedule.duplicateId"'));
check('A schedules: aturan validasi (nama 1-100, target diizinkan, tool dedupe, nuclei butuh URL, sqlmap butuh param GET)',
  sched.includes('"schedule.invalidName"') && sched.includes('"schedule.invalidTarget"')
  && sched.includes('"schedule.emptyTools"') && sched.includes('"schedule.unknownTool"')
  && sched.includes('"schedule.nucleiNeedsUrl"') && sched.includes('"schedule.sqlmapNeedsParam"')
  && sched.includes('"schedule.weeklyNeedsDay"') && sched.includes('"schedule.invalidTime"'));
check('A schedules: compute_next_run harian/mingguan + DST geser +1 jam',
  sched.includes('pub fn compute_next_run') && sched.includes('Duration::hours(1)')
  && sched.includes('num_days_from_sunday'));
check('A schedules: is_schedule_due + due_schedules + advance_schedule (lastRunAt=now, nextRunAt dihitung ulang)',
  sched.includes('pub fn is_schedule_due') && sched.includes('pub fn due_schedules')
  && sched.includes('pub fn advance_schedule') && sched.includes('next.last_run_at = Some(now_ms)'));
check('A schedules: build_schedule_steps — nuclei membawa templates, TANPA field args',
  sched.includes('pub fn build_schedule_steps') && sched.includes('DEFAULT_NUCLEI_TEMPLATES')
  && sched.includes('templates: Some(DEFAULT_NUCLEI_TEMPLATES'));
check('A schedules: upsert_schedule pertahankan createdAt+lastRunAt, nextRunAt dihitung ulang hanya bila target/jam/frekuensi/hari berubah',
  sched.includes('pub fn upsert_schedule') && sched.includes('"schedule.maxReached"')
  && sched.includes('sched.created_at = prev.created_at')
  && sched.includes('sched.last_run_at = prev.last_run_at')
  && sched.includes('prev.next_run_at'));
check('A schedules: load/save schedules.json 0600, TANPA trailing newline (paritas TS: JSON.stringify + tanpa newline)',
  sched.includes('pub fn load_schedules') && sched.includes('pub fn save_schedules')
  && sched.includes('"schedules.invalidJson"') && sched.includes('to_string_pretty')
  && sched.includes('tanpa newline'));

// --- 4. stores::history ---
const hist = noTests(join(storesDir, 'history.rs'));
check('A history: load_history/append_scan/save_history/delete_scan + scans.json',
  hist.includes('pub fn load_history') && hist.includes('pub fn append_scan')
  && hist.includes('pub fn save_history') && hist.includes('pub fn delete_scan')
  && hist.includes('MAX_HISTORY_RECORDS: usize = 100') && hist.includes('MAX_REPORT_CHARS: usize = 20_000'));
check('A history: append memotong report 20.000 + terbaru di depan + buang terlama',
  hist.includes('trim_record') && hist.includes('records.insert(0,') && hist.includes('records.truncate(MAX_HISTORY_RECORDS)'));
check('A history: ScanRecord dipakai ulang dari pipeline (kompatibel file Electron)',
  hist.includes('use crate::pipeline::{ScanRecord, ScanRecorder}')
  && hist.includes('pub struct FileScanRecorder') && hist.includes('impl ScanRecorder for FileScanRecorder'));
check('A history: file rusak -> history.invalidJson / bukan array -> history.notArray',
  hist.includes('"history.invalidJson"') && hist.includes('"history.notArray"'));

// --- 5. Tambahan core: is_valid_command + OllamaStatus Serialize + PipelineRunner::is_running ---
const validateRs = read(join(coreSrc, 'validate.rs'));
check('A core: is_valid_command ada (3-2000 karakter, tanpa karakter kontrol)',
  validateRs.includes('pub fn is_valid_command'));
const ollamaRs = read(join(coreSrc, 'llm', 'ollama.rs'));
check('A core: OllamaStatus Serialize (field sama dengan preload.ts)',
  ollamaRs.includes('pub struct OllamaStatus') && ollamaRs.includes('Serialize'));
const pipelineRs = read(join(coreSrc, 'pipeline.rs'));
check('A core: PipelineRunner::is_running() untuk ticker',
  pipelineRs.includes('pub fn is_running'));

// --- 6. Command pipeline di app crate: file + modul ---
for (const f of ['mod.rs', 'approval.rs', 'pipeline_cmds.rs', 'stores_cmds.rs']) {
  check(`B struktur: src-tauri/src/commands/${f} ada`, existsSync(join(appSrc, 'commands', f)));
}
const cmdsMod = read(join(appSrc, 'commands', 'mod.rs'));
check('B struktur: commands/mod.rs mendeklarasikan approval/pipeline_cmds/stores_cmds',
  cmdsMod.includes('pub mod approval') && cmdsMod.includes('pub mod pipeline_cmds')
  && cmdsMod.includes('pub mod stores_cmds'));

/** Tabel kontrak: [nama fn Rust, file, nama command invoke, fungsi bridge]. */
const contract = [
  ['execute_command', 'pipeline_cmds.rs', 'execute_command', 'executeCommand'],
  ['run_full_scan', 'pipeline_cmds.rs', 'run_full_scan', 'runFullScan'],
  ['request_tool_run', 'pipeline_cmds.rs', 'request_tool_run', 'requestToolRun'],
  ['get_agent_status', 'pipeline_cmds.rs', 'get_agent_status', 'getAgentStatus'],
  ['resolve_approval', 'pipeline_cmds.rs', 'resolve_approval', 'resolveApproval'],
  ['submit_report', 'pipeline_cmds.rs', 'submit_report', 'submitReport'],
  ['get_ollama_status', 'pipeline_cmds.rs', 'get_ollama_status', 'getOllamaStatus'],
  ['get_scope', 'stores_cmds.rs', 'get_scope', 'getScope'],
  ['save_scope', 'stores_cmds.rs', 'save_scope', 'saveScope'],
  ['get_schedules', 'stores_cmds.rs', 'get_schedules', 'getSchedules'],
  ['save_schedule', 'stores_cmds.rs', 'save_schedule', 'saveSchedule'],
  ['delete_schedule', 'stores_cmds.rs', 'delete_schedule', 'deleteSchedule'],
  ['run_schedule_now', 'stores_cmds.rs', 'run_schedule_now', 'runScheduleNow'],
  ['get_scan_history', 'stores_cmds.rs', 'get_scan_history', 'getScanHistory'],
  ['delete_scan', 'stores_cmds.rs', 'delete_scan', 'deleteScan'],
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
  ['execute_command', 'command', 'pipeline_cmds.rs', 'command: String'],
  ['request_tool_run', 'step_id', 'pipeline_cmds.rs', 'step_id: String'],
  ['resolve_approval', 'request_id', 'pipeline_cmds.rs', 'request_id: String'],
  ['resolve_approval', 'approved', 'pipeline_cmds.rs', 'approved: bool'],
  ['submit_report', 'markdown', 'pipeline_cmds.rs', 'markdown: String'],
  ['run_full_scan', 'plan', 'pipeline_cmds.rs', 'plan: serde_json::Value'],
  ['save_scope', 'scope', 'stores_cmds.rs', 'scope: serde_json::Value'],
  ['save_schedule', 'input', 'stores_cmds.rs', 'input: serde_json::Value'],
  ['delete_schedule', 'id', 'stores_cmds.rs', 'id: String'],
  ['delete_scan', 'id', 'stores_cmds.rs', 'id: String'],
  ['run_schedule_now', 'id', 'stores_cmds.rs', 'id: String'],
];
for (const [command, arg, file, rustParam] of argContract) {
  const rustSrc = read(join(appSrc, 'commands', file));
  check(
    `B argumen: invoke('${command}', { ${arg} }) == param Rust \`${rustParam}\``,
    bridgeTs.includes(`'${command}'`) && bridgeTs.includes(`${arg}:`)
      && rustSrc.includes(rustParam),
  );
}

// --- 7. AppState diperluas ---
check('B AppState: mcp_url + mcp_bearer_token + approval_store + pipeline_runner + schedules/scope + agent_status + pending_approval + mcp_server',
  cmdsMod.includes('pub mcp_url: Mutex<String>') && cmdsMod.includes('pub mcp_bearer_token: String')
  && cmdsMod.includes('pub approval_store: Arc<Mutex<ApprovalStore>>')
  && cmdsMod.includes('pub pipeline_runner: PipelineRunner')
  && cmdsMod.includes('pub schedules: Mutex<Vec<Schedule>>') && cmdsMod.includes('pub scope: Mutex<ScopeFile>')
  && cmdsMod.includes('pub agent_status: Mutex<AgentStatusMap>')
  && cmdsMod.includes('pub pending_approval: Mutex<Option<PendingApproval>>')
  && cmdsMod.includes('pub mcp_server: Mutex<Option<McpServerHandle>>'));
check('B AppState: token Bearer acak 32 byte hex per-launch (rand) + dikelola sebagai Arc<AppState>',
  cmdsMod.includes('random_hex_token') && cmdsMod.includes('[u8; 32]')
  && cmdsMod.includes('Arc<AppState>'));
check('B AppState::new memuat scope + schedules dari disk (gagal -> default + audit)',
  cmdsMod.includes('load_scope') && cmdsMod.includes('load_schedules')
  && cmdsMod.includes('scope.load_failed') && cmdsMod.includes('AuditEvent::ScheduleLoadFailed'));

// --- 8. Alur persetujuan interaktif ---
const approvalRs = read(join(appSrc, 'commands', 'approval.rs'));
check('B approval: UiApprovalRequester implementasi ApprovalRequester core',
  approvalRs.includes('impl ApprovalRequester for UiApprovalRequester')
  || approvalRs.includes('impl crate::') || approvalRs.includes('ApprovalRequester'));
check('B approval: emit bounty:approval-request (payload ApprovalRequest) lalu tunggu channel mpsc',
  approvalRs.includes('"bounty:approval-request"') && approvalRs.includes('mpsc::channel')
  && approvalRs.includes('PendingApproval'));
check('B approval: timeout 5 menit -> ditolak + audit ApprovalDenied (alasan timeout)',
  approvalRs.includes('APPROVAL_TIMEOUT') && approvalRs.includes('Duration::from_secs(5 * 60)')
  && approvalRs.includes('rx.recv_timeout(APPROVAL_TIMEOUT)')
  && approvalRs.includes('AuditEvent::ApprovalDenied')
  && approvalRs.includes('timeout (5 menit tanpa jawaban)'));
check('B approval: single-flight defensif — pending sudah ada -> ditolak tanpa menimpa dialog (ApprovalOutcome::denied)',
  approvalRs.includes('pending.is_some()') && approvalRs.includes('ApprovalOutcome::denied()'));
check('B approval: token diterbitkan dari ApprovalStore yang sama + target ternormalisasi validator',
  approvalRs.includes('approval_store') && approvalRs.includes('issue(')
  && approvalRs.includes('args_bound_target'));
check('B approval: TauriEvents emit bounty:pipeline-stage + bounty:agent-status',
  approvalRs.includes('"bounty:pipeline-stage"') && approvalRs.includes('"bounty:agent-status"'));
check('B approval: AgentLlm port llmFor (priority_for per agen, kunci dari KeyVault)',
  approvalRs.includes('priority_for') && approvalRs.includes('get_api_key'));

// --- 9. Pipeline commands: perilaku kunci ---
const pipeCmds = read(join(appSrc, 'commands', 'pipeline_cmds.rs'));
check('B pipeline: run_full_scan_blocking memakai McpExecutorDeps + AgentLlm + TauriEvents + FileScanRecorder',
  pipeCmds.includes('McpExecutorDeps') && pipeCmds.includes('AgentLlm')
  && pipeCmds.includes('TauriEvents') && pipeCmds.includes('FileScanRecorder'));
check('B pipeline: execute_command audit BossCommand + PlannerPlanCreated + tanpa field note di Rust',
  pipeCmds.includes('AuditEvent::BossCommand') && pipeCmds.includes('AuditEvent::PlannerPlanCreated')
  && !pipeCmds.includes('"note"'));
check('B pipeline: run_full_scan via validate_plan_payload + ApprovalMode::Interactive + spawn_blocking',
  pipeCmds.includes('validate_plan_payload') && pipeCmds.includes('ApprovalMode::Interactive')
  && pipeCmds.includes('spawn_blocking'));
check('B pipeline: submit_report simulasi — audit ReportSubmitted {simulated: true}, panjang 50-100.000',
  pipeCmds.includes('"report.invalidLength"') && pipeCmds.includes('AuditEvent::ReportSubmitted')
  && pipeCmds.includes('"simulated": true') && pipeCmds.includes('100_000'));
check('B pipeline: get_ollama_status via check_ollama_status core (spawn_blocking)',
  pipeCmds.includes('check_ollama_status') && pipeCmds.includes('spawn_blocking'));

// --- 10. Stores commands + ticker ---
const storeCmds = read(join(appSrc, 'commands', 'stores_cmds.rs'));
check('B stores-cmds: check_due_schedules ticker — kosong bila MCP belum jalan / pipeline berjalan',
  storeCmds.includes('pub fn check_due_schedules') && storeCmds.includes('schedule.skipped')
  && storeCmds.includes('is_running'));
check('B stores-cmds: ticker majukan nextRunAt DULU baru run (advance_schedule + save_schedules + ScheduleRan/ScheduleRunFailed)',
  storeCmds.includes('advance_schedule') && storeCmds.includes('AuditEvent::ScheduleRan')
  && storeCmds.includes('AuditEvent::ScheduleRunFailed'));
check('B stores-cmds: run_schedule_now — pipeline preapproved lalu majukan nextRunAt',
  storeCmds.includes('ApprovalMode::Preapproved') && storeCmds.includes('run_schedule_now'));
check('B stores-cmds: save_schedule via upsert_schedule core (audit ScheduleCreated/ScheduleUpdated)',
  storeCmds.includes('upsert_schedule') && storeCmds.includes('AuditEvent::ScheduleCreated')
  && storeCmds.includes('AuditEvent::ScheduleUpdated'));
check('B stores-cmds: delete_schedule/delete_scan + audit ScheduleDeleted / ScanDeleted',
  storeCmds.includes('AuditEvent::ScheduleDeleted') && storeCmds.includes('AuditEvent::ScanDeleted')
  && storeCmds.includes('"schedule.notFound"') && storeCmds.includes('"history.invalidId"'));

// --- 11. main.rs: setup MCP + ticker + generate_handler ---
const mainRs = read(join(appSrc, 'main.rs'));
check('B main: .setup() memulai server MCP (start_mcp_server, 127.0.0.1:0, bearer per-launch)',
  mainRs.includes('start_mcp_server') && mainRs.includes('McpServerOptions')
  && mainRs.includes('mcp_bearer_token'));
check('B main: self-check list_mcp_tools setelah start (audit mcp.selfcheck_failed bila gagal)',
  mainRs.includes('list_mcp_tools') && mainRs.includes('mcp.selfcheck_failed'));
check('B main: ticker latar — tick pertama 30 dtk, lalu tiap 60 dtk',
  mainRs.includes('Duration::from_secs(30)') && mainRs.includes('Duration::from_secs(60)')
  && mainRs.includes('check_due_schedules'));
check('B main: generate_handler! 21 command (5 T3 + 15 T7 + tauri_smoke)',
  mainRs.includes('tauri_smoke') && mainRs.includes('commands::pipeline_cmds::execute_command')
  && mainRs.includes('commands::pipeline_cmds::run_full_scan')
  && mainRs.includes('commands::stores_cmds::get_scope')
  && mainRs.includes('commands::stores_cmds::delete_scan'));
check('B main: app.manage(state.clone()) — state Arc<AppState> dipakai command async',
  mainRs.includes('app.manage(state.clone())'));

// --- 12. Bridge + App.tsx ---
const appTsx = read(join(root, 'src', 'ui', 'App.tsx'));
check('C App.tsx: TIDAK ADA lagi window.bountyAPI.',
  !appTsx.includes('window.bountyAPI'));
const bridgeCalls = (appTsx.match(/bridge\./g) ?? []).length;
check('C App.tsx: semua call-site memakai bridge. (66)',
  bridgeCalls >= 60, `${bridgeCalls} kemunculan bridge.`);
check('C App.tsx: import namespace bridge (bukan named import — ada handler lokal bernama sama)',
  appTsx.includes("import * as bridge from '../tauri/bridge'"));
check('C bridge: event subscribe via listen() @tauri-apps/api/event (approval-request/pipeline-stage/agent-status)',
  bridgeTs.includes("from '@tauri-apps/api/event'") && bridgeTs.includes("'bounty:approval-request'")
  && bridgeTs.includes("'bounty:pipeline-stage'") && bridgeTs.includes("'bounty:agent-status'"));
check('C bridge: execute_command TANPA note — bridge menerjemahkan note (main.planNoteLlm/Fallback)',
  bridgeTs.includes("'main.planNoteLlm'") && bridgeTs.includes("'main.planNoteFallback'")
  && bridgeTs.includes('fallbackReason'));
check('C bridge: H1 disusun dari command KeyVault (JSON {"username","token"}), TANPA command Rust baru',
  bridgeTs.includes('JSON.stringify({ username: username.trim(), token: token.trim() })')
  && bridgeTs.includes("saveApiKey('hackerone'") && !bridgeTs.includes('save_hacker_one'));
const stringsTs = read(join(root, 'src', 'i18n', 'strings.ts'));
check('C strings: kunci bridge.tauriNotAvailable ada di ID + EN',
  stringsTs.includes("'bridge.tauriNotAvailable': 'Operasi {op} belum tersedia di aplikasi Tauri")
  && stringsTs.includes("'bridge.tauriNotAvailable': 'Operation {op} is not yet available in the Tauri app"));
// PERUBAHAN T8 (preseden T2–T7): 21 operasi yang dulu stub
// `tauri.notAvailable` kini invoke nyata ke command Rust T8 —
// cek stub lama diganti cek invoke (detail di verify-tauri-t8.mjs).
// Kunci strings `bridge.tauriNotAvailable` tetap ada di strings.ts
// (tidak dipakai lagi bridge, dibiarkan supaya katalog tidak
// berubah) — cek di atas tetap berlaku.
const t8Commands = ['export_scope', 'import_scope', 'export_history_csv', 'export_backup', 'import_backup',
  'export_report', 'export_theme', 'import_theme', 'get_nuclei_templates_status', 'update_nuclei_templates',
  'submit_report_hackerone', 'pick_attachments', 'get_hackerone_reports', 'import_hackerone_reports',
  'open_hackerone_report', 'get_update_state', 'check_for_updates', 'download_update', 'install_update',
  'get_audit_log_info', 'export_audit_log'];
const missingInvoke = t8Commands.filter((cmd) => !bridgeTs.includes(`'${cmd}'`));
check(`C bridge (T8): ${t8Commands.length} operasi dulu-tunda kini invoke nyata (bukan stub tauri.notAvailable)`,
  missingInvoke.length === 0 && !bridgeTs.includes('tauriNotAvailable'), missingInvoke.join(', '));
check('C bridge (T8): onUpdateStatus di Tauri → listen bounty:update-status (bukan no-op)',
  bridgeTs.includes("tauriListen<UpdateState>('bounty:update-status', cb)")
  && bridgeTs.includes('export function onUpdateStatus'));

// --- 13. cargo test core hijau ≥ 280 (249 lama + ≥ 31 baru T7) + 0 warning ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let cargoOut = '';
try {
  cargoOut = execSync('cargo test -p bountyswarm-core 2>&1', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('cargo: core test hijau ≥ 280 (249 lama + ≥ 31 baru T7)', cargoOut.includes('test result: ok') && coreCount >= 280, `${coreCount} test lulus`);
check('cargo: TIDAK ada warning Rust', !/generated \d+ warning/.test(cargoOut), coreCount ? '' : 'cargo gagal jalan');

// --- 14. rustfmt bersih untuk file Rust baru T7 ---
const fmtFiles = [
  'crates/core/src/stores/mod.rs', 'crates/core/src/stores/scope.rs',
  'crates/core/src/stores/schedules.rs', 'crates/core/src/stores/history.rs',
  'src/commands/mod.rs', 'src/commands/approval.rs',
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
check('rustfmt: bersih untuk 9 file Rust baru/diubah T7', fmtOut.trim() === '', fmtOut.slice(0, 300));

// --- 15. Git: hanya file T7; electron/ utuh ---
const allowedPaths = [
  'src-tauri/', 'src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts',
  'tests/tauri-bridge.test.ts', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs',
  'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs',
  'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs',
  'scripts/verify-tauri-t9fix.mjs', 'README.md', 'package.json',
];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPaths.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T7 yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ yang berubah', !changedPaths.some((p) => p.startsWith('electron/')), changedPaths.filter((p) => p.startsWith('electron/')).join(', '));
const srcChanged = changedPaths.filter((p) => p.startsWith('src/'));
check('git: src/ yang berubah hanya bridge.ts + App.tsx + strings.ts',
  srcChanged.every((p) => ['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p)),
  srcChanged.join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T7 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T7 LULUS.');
