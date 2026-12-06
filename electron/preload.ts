/**
 * BountySwarm — PRELOAD (the only code that touches both worlds)
 *
 * Runs in an isolated context with `contextIsolation: true`.
 * It exposes ONE narrow, typed surface — `window.bountyAPI` — via
 * `contextBridge`. No Node APIs, no `require`, no direct IPC channel
 * names leak to the renderer; the renderer can only call the methods
 * listed here, and main.ts re-validates every argument.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { UpdateState } from '../src/updates/updateState';
import type { ImportedReport } from './integrations/hackerone';
import type { PanelTheme } from '../src/ui/panelThemes';
import type { AccentChoice } from '../src/ui/accentColors';
import type { FontSizeChoice } from '../src/ui/fontSize';
import type { HighContrastChoice } from '../src/ui/highContrast';
import type { Language } from '../src/i18n/strings';

export type { UpdateState, ImportedReport, PanelTheme, Language };

export interface HackerOneReportsFile {
  importedAt: number | null;
  reports: ImportedReport[];
}

export type AgentId = 'planner' | 'executor' | 'analyst' | 'reporter';
export type AgentStatus = 'idle' | 'working' | 'waiting-approval' | 'done';
export type ApiProvider = 'gemini' | 'deepseek' | 'ollama' | 'claude' | 'hackerone';

export interface PlanStep {
  id: string;
  title: string;
  tool: 'nmap' | 'nuclei' | 'sqlmap' | 'manual';
  target: string;
  requiresApproval: boolean;
  /** Nuclei saja: template yang dipakai langkah ini (default http/technologies). */
  templates?: string;
}

export interface Plan {
  command: string;
  target: string;
  steps: PlanStep[];
}

export interface OllamaStatus {
  available: boolean;
  models: string[];
  model: string;
  error?: string;
}

export interface OpenPort {
  port: number;
  protocol: 'tcp' | 'udp';
  state: string;
  service: string;
}

export interface NmapToolArgs {
  target: string;
  ports: string;
  serviceScan: boolean;
}

export interface NucleiToolArgs {
  targetUrl: string;
  templates: string;
  severity?: string;
}

export interface SqlmapToolArgs {
  targetUrl: string;
}

export type ApprovalTool = 'run_nmap' | 'run_nuclei' | 'run_sqlmap';

export interface ApprovalRequest {
  requestId: string;
  stepId: string;
  tool: ApprovalTool;
  target: string;
  args: NmapToolArgs | NucleiToolArgs | SqlmapToolArgs;
}

export interface NucleiFinding {
  templateId: string;
  name: string;
  severity: string;
  matchedAt: string;
  host: string;
  description?: string;
}

export interface SqlmapFinding {
  parameter: string;
  type: string;
  title: string;
}

export type ToolRunStatus = 'done' | 'denied' | 'failed' | 'skipped';

export interface ToolRunResult {
  status: ToolRunStatus;
  stepId: string;
  ok: boolean;
  openPorts?: OpenPort[];
  nucleiFindings?: NucleiFinding[];
  sqlmapResult?: { vulnerable: boolean; findings: SqlmapFinding[] };
  rawOutput?: string;
  error?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

/** Fase 6 — Scope program: program mana yang mengizinkan target apa, dengan tool apa. */
export type ScopeTool = 'nmap' | 'nuclei' | 'sqlmap';
export interface ProgramScope {
  handle: string;
  domains: string[];
  tools: ScopeTool[];
  notes?: string;
}
export interface ScopeFile {
  programs: ProgramScope[];
}
/** Hasil gerbang scope untuk satu langkah rencana. */
export interface StepScope {
  stepId: string;
  allowed: boolean;
  kind: 'local' | 'program' | 'denied' | 'manual';
  program: string | null;
}

/** Fase 7 — Status template Nuclei (bawaan vs resmi). */
export interface TemplatesStatus {
  bundledDir: string;
  bundledCount: number;
  officialDir: string;
  officialCount: number;
  officialVersion: string | null;
  officialUpdatedAt: number | null;
  nucleiAvailable: boolean;
}

/** Fase 8 — Lampiran laporan yang dipilih Bos (path + nama + ukuran). */
export interface ReportAttachment {
  path: string;
  name: string;
  size: number;
}

/** Fase 8 — Satu entri riwayat scan (full-scan yang selesai). */
export interface ScanHistoryEntry {
  id: string;
  createdAt: number;
  target: string;
  program: string | null;
  scheduleId?: string | null;
  source: string;
  steps: Array<{ stepId: string; tool: string; target: string; status: 'ok' | 'error' | 'denied' }>;
  findings: Array<{ title: string; severity: Severity; confidence: 'high' | 'medium' | 'low' }>;
  discarded: Array<{ title: string; reason: string }>;
  reportMarkdown: string;
}

/** Fase 11 — Satu jadwal scan berkala. */
export interface Schedule {
  id: string;
  name: string;
  target: string;
  tools: ScopeTool[];
  cadence: 'daily' | 'weekly';
  timeOfDay: string;
  daysOfWeek: number[];
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
  nextRunAt: number;
}
export interface AppSettings {
  notificationsEnabled: boolean;
  theme: 'system' | 'dark' | 'light';
  /** Fase 16 — mode fokus: panel sekunder disembunyikan. */
  focusMode: boolean;
  /** Fase 20 — periksa pembaruan saat aplikasi dibuka. */
  updatesEnabled: boolean;
  /** Fase 23 — tema per-panel: panel → 'inherit' | 'dark' | 'light'. */
  panelThemes: Record<string, PanelTheme>;
  /** Fase 24 — bahasa UI: 'id' | 'en'. */
  language: Language;
  /** Fase 26 — warna aksen: preset atau hex kustom. */
  accent: AccentChoice;
  /** Fase 28 — mode kontras tinggi (tri-state Fase 30: 'auto' = ikut prefers-contrast OS). */
  highContrast: HighContrastChoice;
  /** Fase 29 — ukuran font aplikasi: 'small' | 'medium' | 'large' | 'xlarge'. */
  fontSize: FontSizeChoice;
}

export interface Finding {
  title: string;
  severity: Severity;
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
  reproduction: string;
  recommendation: string;
}

export interface AnalysisResult {
  findings: Finding[];
  discarded: { title: string; reason: string }[];
  source: 'llm' | 'template-fallback';
  fallbackReason?: string;
}

export interface ReportResult {
  markdown: string;
  source: 'llm' | 'template-fallback';
  fallbackReason?: string;
}

export interface FullScanResult {
  ok: boolean;
  target: string;
  executorResults: ToolRunResult[];
  analysis: AnalysisResult;
  report: ReportResult;
}

export interface PipelineStage {
  stage: 'executor' | 'analyst' | 'reporter' | 'done';
  detail: string;
}

export interface BountyAPI {
  /** Save an API key (encrypted in main via safeStorage). Never returns a key. */
  saveApiKey(provider: ApiProvider, apiKey: string): Promise<{ ok: boolean }>;
  deleteApiKey(provider: ApiProvider): Promise<{ ok: boolean }>;
  /** Which providers have a key stored — booleans only, no key material. */
  getApiKeyStatus(): Promise<{ configured: ApiProvider[]; encryptionAvailable: boolean }>;
  getAgentStatus(): Promise<Record<AgentId, AgentStatus>>;
  /** Ollama lokal: sedang berjalan? model apa saja yang terpasang? */
  getOllamaStatus(): Promise<OllamaStatus>;
  /** Send a high-level Boss command. Fase 2: Planner via Ollama, fallback template lokal. */
  executeCommand(command: string): Promise<{ ok: boolean; plan: Plan; source: 'llm' | 'template-fallback'; note: string; scope: StepScope[] }>;
  /** Fase 6 — Scope program: baca/simpan daftar program (domain + tool yang diizinkan). */
  getScope(): Promise<ScopeFile>;
  saveScope(scope: ScopeFile): Promise<{ ok: boolean; scope: ScopeFile }>;
  /** Fase 7 — Ekspor scope ke file JSON / impor dari file JSON (dialog sistem). */
  exportScope(): Promise<{ ok: boolean; cancelled?: boolean; path?: string }>;
  importScope(): Promise<{ ok: boolean; cancelled?: boolean; scope?: ScopeFile }>;
  /** Fase 7 — Template Nuclei: status bawaan vs resmi + unduh template resmi. */
  getNucleiTemplatesStatus(): Promise<TemplatesStatus>;
  updateNucleiTemplates(): Promise<{ ok: boolean; status: TemplatesStatus; output: string }>;
  /** Jalankan satu langkah tool (Fase 3/5: run_nmap / run_nuclei / run_sqlmap). Menunggu persetujuan Bos di dialog UI. */
  requestToolRun(stepId: string, tool: ApprovalTool, target: string): Promise<ToolRunResult>;
  /** Jalankan seluruh pipeline Fase 4: Executor -> Analyst -> Reporter. */
  runFullScan(plan: Plan): Promise<FullScanResult>;
  /** Kirim draf laporan (Fase 4: simulasi — dicatat di audit log). */
  submitReport(markdown: string): Promise<{ ok: boolean; simulated: boolean }>;
  /** Simpan kredensial HackerOne (username + API token) terenkripsi di KeyVault. */
  saveHackerOne(username: string, token: string): Promise<{ ok: boolean }>;
  deleteHackerOne(): Promise<{ ok: boolean }>;
  /** Apakah kredensial HackerOne tersimpan + username-nya (bukan token). */
  getHackerOneStatus(): Promise<{ configured: boolean; username: string | null }>;
  /** Kirim draf laporan sungguhan ke HackerOne (butuh kredensial + team_handle program). */
  submitReportHackerOne(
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
  }>;
  /** Fase 8 — Pilih lampiran lewat dialog sistem (maks 5 file, 10 MB/file). */
  pickAttachments(): Promise<{
    ok: boolean;
    cancelled?: boolean;
    files: ReportAttachment[];
    skipped: Array<{ name: string; reason: string }>;
  }>;
  /** Fase 8 — Riwayat scan: baca + hapus satu entri. */
  getScanHistory(): Promise<ScanHistoryEntry[]>;
  deleteScan(id: string): Promise<{ ok: boolean; history: ScanHistoryEntry[] }>;
  /** Fase 11 — Jadwal scan berkala. */
  getSchedules(): Promise<Schedule[]>;
  saveSchedule(schedule: Schedule): Promise<{ ok: boolean; schedules: Schedule[] }>;
  deleteSchedule(id: string): Promise<{ ok: boolean; schedules: Schedule[] }>;
  runScheduleNow(id: string): Promise<FullScanResult>;
  /** Fase 14 — Ekspor seluruh riwayat scan ke file CSV (atau sebagian bila diberi daftar ID, Fase 15). */
  exportHistoryCsv(scanIds?: string[]): Promise<{ ok: boolean; cancelled?: boolean; path?: string; scans?: number }>;
  /** Fase 18 — Cadangkan semua data ke satu file JSON (kunci API tidak ikut). */
  exportBackup(): Promise<{ ok: boolean; cancelled?: boolean; path?: string; counts?: { scans: number; schedules: number; programs: number; auditLines: number }; warnings?: string[] }>;
  /** Fase 18 — Pulihkan data dari file cadangan (semua-atau-tidak-sama-sekali). */
  importBackup(): Promise<{ ok: boolean; cancelled?: boolean; errors?: string[]; restored?: { scans: number; schedules: number; programs: number; auditAppended: number } }>;
  /** Fase 27 — Ekspor tema aktif ke file JSON (tampilan saja). */
  exportTheme(): Promise<{ ok: boolean; cancelled?: boolean; path?: string }>;
  /** Fase 27 — Impor file tema; bila ok, pengaturan yang dikembalikan sudah menerapkan tema baru. */
  importTheme(): Promise<{ ok: boolean; cancelled?: boolean; errors?: string[]; settings?: AppSettings; path?: string }>;
  /** Fase 9 — Pengaturan aplikasi + ekspor laporan ke file (md/pdf). */
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<{ ok: boolean; settings: AppSettings }>;
  exportReport(payload: { markdown: string; title: string; format: 'md' | 'pdf' }): Promise<{ ok: boolean; cancelled?: boolean; path?: string }>;
  /** Fase 20 — Pembaruan aplikasi (GitHub Releases). */
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<{ ok: boolean }>;
  /** Subscribe ke perubahan status pembaruan dari main. Returns unsubscribe. */
  onUpdateStatus(cb: (state: UpdateState) => void): () => void;
  /** Fase 21 — Audit log: info + ekspor (JSONL/CSV). */
  getAuditLogInfo(): Promise<{ lines: number; firstTs: string | null; lastTs: string | null; skipped: number }>;
  exportAuditLog(format: 'jsonl' | 'csv'): Promise<{ ok: boolean; cancelled?: boolean; path?: string; lines?: number; skipped?: number }>;
  /** Fase 22 — Impor laporan HackerOne (read-only). */
  getHackerOneReports(): Promise<HackerOneReportsFile>;
  importHackerOneReports(): Promise<{ ok: boolean; importedAt: number | null; reports: ImportedReport[] }>;
  /** Fase 22 — Buka laporan di browser (hanya URL hackerone.com/reports/<id>). */
  openHackerOneReport(url: string): Promise<{ ok: boolean }>;
  /** Jawab dialog persetujuan yang sedang tampil. */
  resolveApproval(requestId: string, approved: boolean): Promise<{ ok: boolean }>;
  /** Subscribe ke permintaan persetujuan dari main. Returns unsubscribe. */
  onApprovalRequest(cb: (req: ApprovalRequest) => void): () => void;
  /** Subscribe ke progres pipeline (executor/analyst/reporter/done). */
  onPipelineStage(cb: (stage: PipelineStage) => void): () => void;
  /** Subscribe to live agent-status pushes from main. Returns unsubscribe. */
  onAgentStatus(cb: (status: Record<AgentId, AgentStatus>) => void): () => void;
}

const api: BountyAPI = {
  saveApiKey: (provider, apiKey) => ipcRenderer.invoke('bounty:save-api-key', provider, apiKey),
  deleteApiKey: (provider) => ipcRenderer.invoke('bounty:delete-api-key', provider),
  getApiKeyStatus: () => ipcRenderer.invoke('bounty:get-api-key-status'),
  getAgentStatus: () => ipcRenderer.invoke('bounty:get-agent-status'),
  getOllamaStatus: () => ipcRenderer.invoke('bounty:get-ollama-status'),
  executeCommand: (command) => ipcRenderer.invoke('bounty:execute-command', command),
  getScope: () => ipcRenderer.invoke('bounty:get-scope'),
  saveScope: (scope) => ipcRenderer.invoke('bounty:save-scope', scope),
  exportScope: () => ipcRenderer.invoke('bounty:export-scope'),
  importScope: () => ipcRenderer.invoke('bounty:import-scope'),
  getNucleiTemplatesStatus: () => ipcRenderer.invoke('bounty:get-nuclei-templates-status'),
  updateNucleiTemplates: () => ipcRenderer.invoke('bounty:update-nuclei-templates'),
  requestToolRun: (stepId, tool, target) => ipcRenderer.invoke('bounty:request-tool-run', { stepId, tool, target }),
  runFullScan: (plan) => ipcRenderer.invoke('bounty:run-full-scan', plan),
  submitReport: (markdown) => ipcRenderer.invoke('bounty:submit-report', markdown),
  saveHackerOne: (username, token) => ipcRenderer.invoke('bounty:save-hackerone', username, token),
  deleteHackerOne: () => ipcRenderer.invoke('bounty:delete-hackerone'),
  getHackerOneStatus: () => ipcRenderer.invoke('bounty:get-hackerone-status'),
  submitReportHackerOne: (teamHandle, title, markdown, severityRating, attachmentPaths) =>
    ipcRenderer.invoke('bounty:submit-report-hackerone', { teamHandle, title, markdown, severityRating, attachmentPaths }),
  pickAttachments: () => ipcRenderer.invoke('bounty:pick-attachments'),
  getScanHistory: () => ipcRenderer.invoke('bounty:get-scan-history'),
  deleteScan: (id) => ipcRenderer.invoke('bounty:delete-scan', id),
  getSchedules: () => ipcRenderer.invoke('bounty:get-schedules'),
  saveSchedule: (schedule) => ipcRenderer.invoke('bounty:save-schedule', schedule),
  deleteSchedule: (id) => ipcRenderer.invoke('bounty:delete-schedule', id),
  runScheduleNow: (id) => ipcRenderer.invoke('bounty:run-schedule-now', id),
  exportHistoryCsv: (scanIds) => ipcRenderer.invoke('bounty:export-history-csv', scanIds),
  exportBackup: () => ipcRenderer.invoke('bounty:export-backup'),
  importBackup: () => ipcRenderer.invoke('bounty:import-backup'),
  exportTheme: () => ipcRenderer.invoke('bounty:export-theme'),
  importTheme: () => ipcRenderer.invoke('bounty:import-theme'),
  getSettings: () => ipcRenderer.invoke('bounty:get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('bounty:save-settings', settings),
  exportReport: (payload) => ipcRenderer.invoke('bounty:export-report', payload),
  getUpdateState: () => ipcRenderer.invoke('bounty:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('bounty:check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('bounty:download-update'),
  installUpdate: () => ipcRenderer.invoke('bounty:install-update'),
  onUpdateStatus: (cb) => {
    const listener = (_e: unknown, state: UpdateState) => cb(state);
    ipcRenderer.on('bounty:update-status', listener);
    return () => ipcRenderer.removeListener('bounty:update-status', listener);
  },
  getAuditLogInfo: () => ipcRenderer.invoke('bounty:get-audit-log-info'),
  exportAuditLog: (format) => ipcRenderer.invoke('bounty:export-audit-log', format),
  getHackerOneReports: () => ipcRenderer.invoke('bounty:get-hackerone-reports'),
  importHackerOneReports: () => ipcRenderer.invoke('bounty:import-hackerone-reports'),
  openHackerOneReport: (url) => ipcRenderer.invoke('bounty:open-hackerone-report', url),
  resolveApproval: (requestId, approved) => ipcRenderer.invoke('bounty:resolve-approval', requestId, approved),
  onPipelineStage: (cb) => {
    const listener = (_e: unknown, stage: PipelineStage) => cb(stage);
    ipcRenderer.on('bounty:pipeline-stage', listener);
    return () => ipcRenderer.removeListener('bounty:pipeline-stage', listener);
  },
  onApprovalRequest: (cb) => {
    const listener = (_e: unknown, req: ApprovalRequest) => cb(req);
    ipcRenderer.on('bounty:approval-request', listener);
    return () => ipcRenderer.removeListener('bounty:approval-request', listener);
  },
  onAgentStatus: (cb) => {
    const listener = (_e: unknown, status: Record<AgentId, AgentStatus>) => cb(status);
    ipcRenderer.on('bounty:agent-status', listener);
    return () => ipcRenderer.removeListener('bounty:agent-status', listener);
  },
};

contextBridge.exposeInMainWorld('bountyAPI', api);

// Renderer-side typing: `src/ui/bountyAPI.d.ts` declares `window.bountyAPI: BountyAPI`.
