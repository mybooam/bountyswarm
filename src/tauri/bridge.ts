/**
 * Bridge — SATU API untuk dua backend: bila `window.bountyAPI` ada
 * (Electron), panggilannya didelegasikan ke sana; bila tidak ada
 * (Tauri), panggil command Rust lewat `invoke()` dari
 * `@tauri-apps/api/core`.
 *
 * Tanda tangan fungsi-fungsi ini SAMA dengan `BountyAPI` di
 * `electron/preload.ts`, supaya migrasi call-site di App.tsx tinggal
 * mengganti `window.bountyAPI.x(...)` menjadi `bridge.x(...)`.
 *
 * Nama command + nama argumen invoke HARUS sama persis dengan command
 * Rust di `src-tauri/src/commands/` (kontrak T7, diperluas T8):
 *   execute_command { command }          — tanpa `note` (bridge yang
 *     menerjemahkan note dari source/fallbackReason, kunci
 *     main.planNoteLlm / main.planNoteFallback)
 *   request_tool_run { step_id, tool, target }
 *   run_full_scan { plan }
 *   get_scope() / save_scope { scope }
 *   get_schedules() / save_schedule { input } / delete_schedule { id }
 *   run_schedule_now { id }
 *   get_scan_history() / delete_scan { id }
 *   get_ollama_status() / get_agent_status()
 *   resolve_approval { request_id, approved }
 *   submit_report { markdown }
 *   get_settings() / save_settings { input }
 *   save_api_key { provider, api_key } / delete_api_key { provider }
 *   get_api_key_status()
 *   export_scope() / import_scope()
 *   get_nuclei_templates_status() / update_nuclei_templates()
 *   submit_report_hackerone { team_handle, title, markdown,
 *     severity_rating, attachment_paths? }
 *   pick_attachments()
 *   export_history_csv { scan_ids? } / export_backup() / import_backup()
 *   export_theme() / import_theme()
 *   export_report { payload }            — payload { markdown, title, format }
 *   get_update_state() / check_for_updates() / download_update()
 *   install_update()
 *   get_audit_log_info() / export_audit_log { format }
 *   get_hackerone_reports() / import_hackerone_reports()
 *   open_hackerone_report { url }
 * Event Tauri (payload SAMA seperti event Electron):
 *   bounty:approval-request / bounty:pipeline-stage / bounty:agent-status
 *   bounty:update-status (UpdateState — T8)
 *
 * HackerOne disusun dari command KeyVault (T3) — TANPA command Rust
 * baru: saveHackerOne menyimpan JSON {"username","token"} di bawah
 * provider 'hackerone'; getHackerOneStatus di mode Tauri mengembalikan
 * username null (username hanya bisa dibaca main process dari isi key
 * yang tersimpan — belum ada command untuk itu; dicatat di README).
 *
 * Impor backup/tema (T8): command Rust mengembalikan `errors` berisi
 * KODE error (bukan pesan) — bridge menerjemahkannya di sini via
 * `errorMessage()` ke bahasa UI aktif, persis pesan yang dikembalikan
 * handler Electron.
 *
 * TIDAK ADA lagi operasi yang ditunda: semua 21 fungsi yang dulu
 * melempar stub di mode Tauri kini invoke nyata (T8).
 *
 * Error: command Rust menolak invoke dengan `CommandError`
 * `{code, message, params?}`. Bila `code` ada di katalog
 * `src/i18n/errors.ts`, pesan diterjemahkan ke bahasa UI aktif
 * (`document.documentElement.lang`, yang di-set App.tsx — fallback
 * 'id'); bila kode tidak dikenal katalog, `message` dipakai apa adanya
 * (sama seperti error upstream Electron yang diteruskan mentah).
 * Error yang dilempar membawa `.code` seperti `CodedError`, supaya
 * penanganan error UI yang sudah ada (`e.message`) tetap bekerja.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { errorMessage, type ErrorCode, type ErrorParams } from '../i18n/errors';
import { t, type Language } from '../i18n/strings';
import type {
  AgentId,
  AgentStatus,
  ApiProvider,
  AppSettings,
  ApprovalRequest,
  BountyAPI,
  FullScanResult,
  HackerOneReportsFile,
  OllamaStatus,
  PipelineStage,
  Plan,
  ReportAttachment,
  Schedule,
  ScanHistoryEntry,
  ScopeFile,
  StepScope,
  TemplatesStatus,
  ToolRunResult,
  UpdateState,
} from '../../electron/preload';

/** Bentuk error yang ditolak `invoke()` oleh command Rust. */
export interface CommandErrorShape {
  code: string;
  message: string;
  params?: ErrorParams;
}

export type BridgeKind = 'electron' | 'tauri';

/** Backend mana yang dipakai panggilan bridge saat ini. */
export function getBridgeKind(): BridgeKind {
  return typeof window !== 'undefined' && (window as unknown as { bountyAPI?: unknown }).bountyAPI
    ? 'electron'
    : 'tauri';
}

/** Bahasa UI aktif — dibaca dari `<html lang>`, fallback 'id'. */
function currentLanguage(): Language {
  if (typeof document === 'undefined') return 'id';
  return document.documentElement.lang === 'en' ? 'en' : 'id';
}

/**
 * Ubah penolakan invoke menjadi Error yang siap ditampilkan UI:
 * kode katalog → pesan terjemahan; kode tak dikenal → pesan mentah.
 * `.code` dipertahankan seperti `CodedError`.
 */
export function toBridgeError(e: unknown): Error {
  if (e !== null && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    const ce = e as CommandErrorShape;
    const translated = errorMessage(ce.code as ErrorCode, currentLanguage(), ce.params);
    const message = translated === ce.code ? ce.message || ce.code : translated;
    const err = new Error(message);
    (err as Error & { code: string }).code = ce.code;
    return err;
  }
  return e instanceof Error ? e : new Error(String(e));
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    // Tanpa argumen, invoke dipanggil dengan 1 parameter saja
    // (bukan `undefined` sebagai argumen kedua).
    return args === undefined ? await invoke<T>(command) : await invoke<T>(command, args);
  } catch (e) {
    throw toBridgeError(e);
  }
}

/**
 * Terjemahkan `errors` berisi KODE katalog (yang dikembalikan command
 * Rust impor backup/tema) menjadi pesan bahasa UI aktif — persis pesan
 * yang dikembalikan handler Electron. Kode yang tidak dikenal katalog
 * dipakai apa adanya (perilaku `errorMessage`).
 */
function translateErrorCodes<T extends { errors?: string[] }>(res: T): T {
  if (!res.errors) return res;
  const lang = currentLanguage();
  return { ...res, errors: res.errors.map((code) => errorMessage(code as ErrorCode, lang)) };
}

/**
 * Langganan event Tauri — `listen()` async, jadi unsubscribe yang
 * dikembalikan harus bekerja walau `listen()` belum selesai: bila
 * unsubscribe dipanggil lebih dulu, listener langsung dilepas begitu
 * `listen()` resolve.
 */
function tauriListen<T>(event: string, cb: (payload: T) => void): () => void {
  let unlisten: (() => void) | undefined;
  let cancelled = false;
  listen<T>(event, (e) => cb(e.payload)).then((u) => {
    if (cancelled) u();
    else unlisten = u;
  });
  return () => {
    if (unlisten) unlisten();
    else cancelled = true;
  };
}

function electronApi(): BountyAPI {
  return (window as unknown as { bountyAPI: BountyAPI }).bountyAPI;
}

/** Salinan settings saat ini. */
export async function getSettings(): Promise<AppSettings> {
  if (getBridgeKind() === 'electron') return electronApi().getSettings();
  return invokeCommand<AppSettings>('get_settings');
}

/** Validasi toleran + simpan settings; mengembalikan settings tersimpan. */
export async function saveSettings(settings: AppSettings): Promise<{ ok: boolean; settings: AppSettings }> {
  if (getBridgeKind() === 'electron') return electronApi().saveSettings(settings);
  return invokeCommand<{ ok: boolean; settings: AppSettings }>('save_settings', { input: settings });
}

/** Simpan API key (tidak pernah mengembalikan key material). */
export async function saveApiKey(provider: ApiProvider, apiKey: string): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().saveApiKey(provider, apiKey);
  return invokeCommand<{ ok: boolean }>('save_api_key', { provider, api_key: apiKey });
}

/** Hapus API key. */
export async function deleteApiKey(provider: ApiProvider): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().deleteApiKey(provider);
  return invokeCommand<{ ok: boolean }>('delete_api_key', { provider });
}

/** Provider terkonfigurasi + apakah backend keychain OS tersedia. */
export async function getApiKeyStatus(): Promise<{ configured: ApiProvider[]; encryptionAvailable: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().getApiKeyStatus();
  return invokeCommand<{ configured: ApiProvider[]; encryptionAvailable: boolean }>('get_api_key_status');
}

/** Status 4 agen saat ini. */
export async function getAgentStatus(): Promise<Record<AgentId, AgentStatus>> {
  if (getBridgeKind() === 'electron') return electronApi().getAgentStatus();
  return invokeCommand<Record<AgentId, AgentStatus>>('get_agent_status');
}

/** Ollama lokal: sedang berjalan? model apa saja yang terpasang? */
export async function getOllamaStatus(): Promise<OllamaStatus> {
  if (getBridgeKind() === 'electron') return electronApi().getOllamaStatus();
  return invokeCommand<OllamaStatus>('get_ollama_status');
}

export interface ExecuteCommandResult {
  ok: boolean;
  plan: Plan;
  source: 'llm' | 'template-fallback';
  note: string;
  scope: StepScope[];
}

/** Kirim perintah tingkat tinggi Bos — Planner via LLM (fallback template lokal). */
export async function executeCommand(command: string): Promise<ExecuteCommandResult> {
  if (getBridgeKind() === 'electron') return electronApi().executeCommand(command);
  const res = await invokeCommand<{
    ok: boolean;
    plan: Plan;
    source: 'llm' | 'template-fallback';
    scope: StepScope[];
    fallbackReason?: string;
  }>('execute_command', { command });
  const lang = currentLanguage();
  const note =
    res.source === 'llm'
      ? t(lang, 'main.planNoteLlm')
      : t(lang, 'main.planNoteFallback', { reason: res.fallbackReason ?? t(lang, 'main.unknownReason') });
  return { ok: res.ok, plan: res.plan, source: res.source, scope: res.scope ?? [], note };
}

/** Scope program: baca daftar program (domain + tool yang diizinkan). */
export async function getScope(): Promise<ScopeFile> {
  if (getBridgeKind() === 'electron') return electronApi().getScope();
  return invokeCommand<ScopeFile>('get_scope');
}

/** Scope program: simpan daftar program (divalidasi + disimpan ke scope.json). */
export async function saveScope(scope: ScopeFile): Promise<{ ok: boolean; scope: ScopeFile }> {
  if (getBridgeKind() === 'electron') return electronApi().saveScope(scope);
  return invokeCommand<{ ok: boolean; scope: ScopeFile }>('save_scope', { scope });
}

/** Ekspor scope ke file JSON (dialog simpan sistem). */
export async function exportScope(): Promise<{ ok: boolean; cancelled?: boolean; path?: string }> {
  if (getBridgeKind() === 'electron') return electronApi().exportScope();
  return invokeCommand<{ ok: boolean; cancelled?: boolean; path?: string }>('export_scope');
}

/** Impor scope dari file JSON. */
export async function importScope(): Promise<{ ok: boolean; cancelled?: boolean; scope?: ScopeFile }> {
  if (getBridgeKind() === 'electron') return electronApi().importScope();
  return invokeCommand<{ ok: boolean; cancelled?: boolean; scope?: ScopeFile }>('import_scope');
}

/** Status template Nuclei (bawaan vs resmi). */
export async function getNucleiTemplatesStatus(): Promise<TemplatesStatus> {
  if (getBridgeKind() === 'electron') return electronApi().getNucleiTemplatesStatus();
  return invokeCommand<TemplatesStatus>('get_nuclei_templates_status');
}

/** Unduh/perbarui template Nuclei resmi. */
export async function updateNucleiTemplates(): Promise<{ ok: boolean; status: TemplatesStatus; output: string }> {
  if (getBridgeKind() === 'electron') return electronApi().updateNucleiTemplates();
  return invokeCommand<{ ok: boolean; status: TemplatesStatus; output: string }>('update_nuclei_templates');
}

/** Jalankan satu langkah tool (menunggu persetujuan Bos di dialog UI). */
export async function requestToolRun(
  stepId: string,
  tool: 'run_nmap' | 'run_nuclei' | 'run_sqlmap',
  target: string,
): Promise<ToolRunResult> {
  if (getBridgeKind() === 'electron') return electronApi().requestToolRun(stepId, tool, target);
  return invokeCommand<ToolRunResult>('request_tool_run', { step_id: stepId, tool, target });
}

/** Jalankan seluruh pipeline: Executor → Analyst → Reporter. */
export async function runFullScan(plan: Plan): Promise<FullScanResult> {
  if (getBridgeKind() === 'electron') return electronApi().runFullScan(plan);
  return invokeCommand<FullScanResult>('run_full_scan', { plan });
}

/** Kirim draf laporan (simulasi — dicatat di audit log). */
export async function submitReport(markdown: string): Promise<{ ok: boolean; simulated: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().submitReport(markdown);
  return invokeCommand<{ ok: boolean; simulated: boolean }>('submit_report', { markdown });
}

/**
 * Simpan kredensial HackerOne (username + API token) — disusun dari
 * command KeyVault: JSON {"username","token"} di bawah provider
 * 'hackerone', persis format Electron.
 */
export async function saveHackerOne(username: string, token: string): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().saveHackerOne(username, token);
  return saveApiKey('hackerone', JSON.stringify({ username: username.trim(), token: token.trim() }));
}

/** Hapus kredensial HackerOne. */
export async function deleteHackerOne(): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().deleteHackerOne();
  return deleteApiKey('hackerone');
}

/**
 * Apakah kredensial HackerOne tersimpan + username-nya. Di mode Tauri
 * username selalu null (hanya main process yang bisa membaca isi key
 * tersimpan — belum ada command untuk itu).
 */
export async function getHackerOneStatus(): Promise<{ configured: boolean; username: string | null }> {
  if (getBridgeKind() === 'electron') return electronApi().getHackerOneStatus();
  const status = await getApiKeyStatus();
  return { configured: status.configured.includes('hackerone'), username: null };
}

/** Kirim draf laporan sungguhan ke HackerOne. */
export async function submitReportHackerOne(
  teamHandle: string,
  title: string,
  markdown: string,
  severityRating: string,
  attachmentPaths?: string[],
): Promise<{
  ok: boolean;
  simulated: boolean;
  reportId: string;
  url: string;
  attachmentIds: string[];
  failedAttachments: Array<{ fileName: string; error: string }>;
  attachmentsSkipped: boolean;
}> {
  if (getBridgeKind() === 'electron') {
    return electronApi().submitReportHackerOne(teamHandle, title, markdown, severityRating, attachmentPaths);
  }
  return invokeCommand<{
    ok: boolean;
    simulated: boolean;
    reportId: string;
    url: string;
    attachmentIds: string[];
    failedAttachments: Array<{ fileName: string; error: string }>;
    attachmentsSkipped: boolean;
  }>('submit_report_hackerone', {
    team_handle: teamHandle,
    title,
    markdown,
    severity_rating: severityRating,
    attachment_paths: attachmentPaths,
  });
}

/** Pilih lampiran lewat dialog sistem. */
export async function pickAttachments(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  files: ReportAttachment[];
  skipped: Array<{ name: string; reason: string }>;
}> {
  if (getBridgeKind() === 'electron') return electronApi().pickAttachments();
  return invokeCommand<{
    ok: boolean;
    cancelled?: boolean;
    files: ReportAttachment[];
    skipped: Array<{ name: string; reason: string }>;
  }>('pick_attachments');
}

/** Riwayat scan: baca seluruh entri. */
export async function getScanHistory(): Promise<ScanHistoryEntry[]> {
  if (getBridgeKind() === 'electron') return electronApi().getScanHistory();
  return invokeCommand<ScanHistoryEntry[]>('get_scan_history');
}

/** Riwayat scan: hapus satu entri. */
export async function deleteScan(id: string): Promise<{ ok: boolean; history: ScanHistoryEntry[] }> {
  if (getBridgeKind() === 'electron') return electronApi().deleteScan(id);
  return invokeCommand<{ ok: boolean; history: ScanHistoryEntry[] }>('delete_scan', { id });
}

/** Jadwal scan berkala: baca daftar. */
export async function getSchedules(): Promise<Schedule[]> {
  if (getBridgeKind() === 'electron') return electronApi().getSchedules();
  return invokeCommand<Schedule[]>('get_schedules');
}

/** Jadwal scan berkala: simpan (buat baru / perbarui) satu jadwal. */
export async function saveSchedule(schedule: Schedule): Promise<{ ok: boolean; schedules: Schedule[] }> {
  if (getBridgeKind() === 'electron') return electronApi().saveSchedule(schedule);
  return invokeCommand<{ ok: boolean; schedules: Schedule[] }>('save_schedule', { input: schedule });
}

/** Jadwal scan berkala: hapus satu jadwal. */
export async function deleteSchedule(id: string): Promise<{ ok: boolean; schedules: Schedule[] }> {
  if (getBridgeKind() === 'electron') return electronApi().deleteSchedule(id);
  return invokeCommand<{ ok: boolean; schedules: Schedule[] }>('delete_schedule', { id });
}

/** Jadwal scan berkala: jalankan satu jadwal sekarang. */
export async function runScheduleNow(id: string): Promise<FullScanResult> {
  if (getBridgeKind() === 'electron') return electronApi().runScheduleNow(id);
  return invokeCommand<FullScanResult>('run_schedule_now', { id });
}

/** Ekspor riwayat scan ke file CSV. */
export async function exportHistoryCsv(
  scanIds?: string[],
): Promise<{ ok: boolean; cancelled?: boolean; path?: string; scans?: number }> {
  if (getBridgeKind() === 'electron') return electronApi().exportHistoryCsv(scanIds);
  return invokeCommand<{ ok: boolean; cancelled?: boolean; path?: string; scans?: number }>(
    'export_history_csv',
    { scan_ids: scanIds },
  );
}

/** Cadangkan semua data ke satu file JSON. */
export async function exportBackup(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  path?: string;
  counts?: { scans: number; schedules: number; programs: number; auditLines: number };
  warnings?: string[];
}> {
  if (getBridgeKind() === 'electron') return electronApi().exportBackup();
  return invokeCommand<{
    ok: boolean;
    cancelled?: boolean;
    path?: string;
    counts?: { scans: number; schedules: number; programs: number; auditLines: number };
    warnings?: string[];
  }>('export_backup');
}

/** Pulihkan data dari file cadangan. */
export async function importBackup(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  errors?: string[];
  restored?: { scans: number; schedules: number; programs: number; auditAppended: number };
}> {
  if (getBridgeKind() === 'electron') return electronApi().importBackup();
  const res = await invokeCommand<{
    ok: boolean;
    cancelled?: boolean;
    errors?: string[];
    restored?: { scans: number; schedules: number; programs: number; auditAppended: number };
  }>('import_backup');
  return translateErrorCodes(res);
}

/** Ekspor tema aktif ke file JSON. */
export async function exportTheme(): Promise<{ ok: boolean; cancelled?: boolean; path?: string }> {
  if (getBridgeKind() === 'electron') return electronApi().exportTheme();
  return invokeCommand<{ ok: boolean; cancelled?: boolean; path?: string }>('export_theme');
}

/** Impor file tema. */
export async function importTheme(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  errors?: string[];
  settings?: AppSettings;
  path?: string;
}> {
  if (getBridgeKind() === 'electron') return electronApi().importTheme();
  const res = await invokeCommand<{
    ok: boolean;
    cancelled?: boolean;
    errors?: string[];
    settings?: AppSettings;
    path?: string;
  }>('import_theme');
  return translateErrorCodes(res);
}

/** Ekspor laporan ke file (md/pdf). */
export async function exportReport(payload: {
  markdown: string;
  title: string;
  format: 'md' | 'pdf';
}): Promise<{ ok: boolean; cancelled?: boolean; path?: string }> {
  if (getBridgeKind() === 'electron') return electronApi().exportReport(payload);
  return invokeCommand<{ ok: boolean; cancelled?: boolean; path?: string }>('export_report', { payload });
}

/** Status pembaruan aplikasi. */
export async function getUpdateState(): Promise<UpdateState> {
  if (getBridgeKind() === 'electron') return electronApi().getUpdateState();
  return invokeCommand<UpdateState>('get_update_state');
}

/** Periksa pembaruan. */
export async function checkForUpdates(): Promise<UpdateState> {
  if (getBridgeKind() === 'electron') return electronApi().checkForUpdates();
  return invokeCommand<UpdateState>('check_for_updates');
}

/** Unduh pembaruan. */
export async function downloadUpdate(): Promise<UpdateState> {
  if (getBridgeKind() === 'electron') return electronApi().downloadUpdate();
  return invokeCommand<UpdateState>('download_update');
}

/** Instal pembaruan. */
export async function installUpdate(): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().installUpdate();
  return invokeCommand<{ ok: boolean }>('install_update');
}

/**
 * Subscribe ke perubahan status pembaruan — event
 * `bounty:update-status` yang di-emit command update Rust setiap
 * status berubah (T8; sebelumnya no-op di mode Tauri).
 */
export function onUpdateStatus(cb: (state: UpdateState) => void): () => void {
  if (getBridgeKind() === 'electron') return electronApi().onUpdateStatus(cb);
  return tauriListen<UpdateState>('bounty:update-status', cb);
}

/** Info audit log. */
export async function getAuditLogInfo(): Promise<{
  lines: number;
  firstTs: string | null;
  lastTs: string | null;
  skipped: number;
}> {
  if (getBridgeKind() === 'electron') return electronApi().getAuditLogInfo();
  return invokeCommand<{
    lines: number;
    firstTs: string | null;
    lastTs: string | null;
    skipped: number;
  }>('get_audit_log_info');
}

/** Ekspor audit log (JSONL/CSV). */
export async function exportAuditLog(
  format: 'jsonl' | 'csv',
): Promise<{ ok: boolean; cancelled?: boolean; path?: string; lines?: number; skipped?: number }> {
  if (getBridgeKind() === 'electron') return electronApi().exportAuditLog(format);
  return invokeCommand<{ ok: boolean; cancelled?: boolean; path?: string; lines?: number; skipped?: number }>(
    'export_audit_log',
    { format },
  );
}

/** Laporan HackerOne yang diimpor. */
export async function getHackerOneReports(): Promise<HackerOneReportsFile> {
  if (getBridgeKind() === 'electron') return electronApi().getHackerOneReports();
  return invokeCommand<HackerOneReportsFile>('get_hackerone_reports');
}

/** Impor laporan HackerOne. */
export async function importHackerOneReports(): Promise<{
  ok: boolean;
  importedAt: number | null;
  reports: HackerOneReportsFile['reports'];
}> {
  if (getBridgeKind() === 'electron') return electronApi().importHackerOneReports();
  return invokeCommand<{
    ok: boolean;
    importedAt: number | null;
    reports: HackerOneReportsFile['reports'];
  }>('import_hackerone_reports');
}

/** Buka laporan HackerOne di browser. */
export async function openHackerOneReport(url: string): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().openHackerOneReport(url);
  return invokeCommand<{ ok: boolean }>('open_hackerone_report', { url });
}

/** Jawab dialog persetujuan yang sedang tampil. */
export async function resolveApproval(requestId: string, approved: boolean): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().resolveApproval(requestId, approved);
  return invokeCommand<{ ok: boolean }>('resolve_approval', { request_id: requestId, approved });
}

/** Subscribe ke permintaan persetujuan dari main. Returns unsubscribe. */
export function onApprovalRequest(cb: (req: ApprovalRequest) => void): () => void {
  if (getBridgeKind() === 'electron') return electronApi().onApprovalRequest(cb);
  return tauriListen<ApprovalRequest>('bounty:approval-request', cb);
}

/** Subscribe ke progres pipeline (executor/analyst/reporter/done). */
export function onPipelineStage(cb: (stage: PipelineStage) => void): () => void {
  if (getBridgeKind() === 'electron') return electronApi().onPipelineStage(cb);
  return tauriListen<PipelineStage>('bounty:pipeline-stage', cb);
}

/** Subscribe to live agent-status pushes from main. Returns unsubscribe. */
export function onAgentStatus(cb: (status: Record<AgentId, AgentStatus>) => void): () => void {
  if (getBridgeKind() === 'electron') return electronApi().onAgentStatus(cb);
  return tauriListen<Record<AgentId, AgentStatus>>('bounty:agent-status', cb);
}
