/**
 * BountySwarm — MAIN PROCESS (Electron)
 * Phase 3: MCP server lokal (127.0.0.1 + Bearer) berjalan; Executor
 * menjalankan `run_nmap` lewat MCP — hanya setelah Bos menyetujui di UI.
 *
 * Security invariants (never relax these for speed):
 *  - contextIsolation: true, nodeIntegration: false, sandbox: true
 *  - Renderer has NO Node / fs / API-key access — only the narrow
 *    `window.bountyAPI` surface exposed by preload.ts via contextBridge.
 *  - API keys live only in KeyVault (safeStorage) in this process.
 *  - Every Boss command + decision is written to the audit log.
 *  - MCP server bind 127.0.0.1 saja; tool jalan hanya dengan approvalToken
 *    sekali pakai yang diterbitkan setelah persetujuan Bos.
 */
import { app, BrowserWindow, dialog, ipcMain, Notification, session, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { applyUpdateEvent, initialUpdateState, type UpdateEvent, type UpdateState } from '../src/updates/updateState';
import { randomBytes, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { KeyVault, isSupportedProvider, type ApiProvider } from '../src/security/keyVault';
import { audit } from '../src/security/auditLog';
import { isValidCommand, isAllowedTarget } from '../src/security/validate';
import { TEAM, type AgentStatus } from '../src/agents/team';
import {
  runPlannerTask,
  runExecutorStep,
  runAnalystTask,
  runReporterTask,
  type AnalysisResult,
  type ExecutorResult,
  type ReportResult,
  type ToolResultInput,
} from '../src/agents/crew';
import { generateText } from '../src/llm/generate';
import { priorityFor } from '../src/llm/agentModels';
import { checkOllamaStatus, resolveOllamaModel } from '../src/llm/providers/ollama';
import { createMcpServer } from './mcp/server';
import { ApprovalStore } from './mcp/approvals';
import { callMcpTool, listMcpTools } from './mcp/client';
import {
  listMyReports,
  parseHackerOneCredentials,
  serializeHackerOneCredentials,
  submitToHackerOne,
  submitToHackerOneWithAttachments,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  type AttachmentFile,
  type HackerOneSeverity,
} from './integrations/hackerone';
import { loadHackerOneReports, saveHackerOneReports } from './hackeroneReportsStore';
import { appendScan, deleteScan, loadHistory, saveHistory } from './scanHistory';
import type { ScanRecord } from '../src/history/scanHistory';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type AppSettings } from './settingsStore';
import { CodedError, errorMessage, translateIpcError } from '../src/i18n/errors';
import { t, type Language } from '../src/i18n/strings';
import { renderReportPdf, sanitizeExportFilename, writeMarkdownFile } from './reportExport';
import { buildScheduleSteps, computeNextRun, isScheduleDue, validateSchedule, type Schedule } from '../src/schedules/schedules';
import { loadSchedules, saveSchedules } from './schedulesStore';
import { csvFilename, historyToCsv } from '../src/history/csvExport';
import { auditLinesToAppend, backupFilename, buildBackupFile, validateBackupFile } from '../src/backup/backup';
import { appendAuditLines, readAuditLog, readBackupParts } from './backupStore';
import { buildThemeFile, themeFilename, validateThemeFile } from '../src/theme/themeFile';
import { auditLogFilename, auditLogInfo, auditLogToFormat, type AuditExportFormat } from '../src/security/auditExport';
import type { NmapArgs } from '../src/tools/nmap';
import type { NucleiArgs } from '../src/tools/nuclei';
import type { SqlmapArgs } from '../src/tools/sqlmap';
import { validateNucleiArgs } from '../src/tools/nuclei';
import { validateSqlmapArgs } from '../src/tools/sqlmap';
import { getTemplatesStatus, updateOfficialTemplates } from './mcp/nuclei';
import { checkScope, hostOfTarget, type ScopeFile, type ScopeTool } from '../src/scope/scope';
import { loadScope, saveScope } from './scopeStore';
import type { PlanStep } from './preload';

const isDev = process.env.NODE_ENV !== 'production' && !!process.env.VITE_DEV_SERVER_URL;

/** MCP bearer token — generated fresh per launch, memory-only. */
export const MCP_BEARER_TOKEN = randomBytes(32).toString('hex');

const vault = new KeyVault();
const approvalStore = new ApprovalStore();
/** File scope program yang sedang berlaku (dimuat saat start, ditulis ulang saat disimpan). */
let scopeFile: ScopeFile = { programs: [] };
let appSettings: AppSettings = { ...DEFAULT_SETTINGS };
/** Fase 25 — Bahasa aktif untuk pesan error main process (diikuti Pengaturan; default 'id'). */
let currentLang: Language = 'id';
let schedules: Schedule[] = [];
/** Satu pipeline full-scan berjalan dalam satu waktu (manual atau terjadwal). */
let pipelineRunning = false;
let mainWindow: BrowserWindow | null = null;
let mcpUrl = '';
let stopMcp: (() => Promise<void>) | null = null;
/** Status pembaruan aplikasi (Fase 20) — dipegang main, didorong ke renderer. */
let updateState: UpdateState = initialUpdateState(app.getVersion());
const agentStatus: Record<string, AgentStatus> = Object.fromEntries(TEAM.map((a) => [a.id, 'idle' as AgentStatus]));

function emitAgentStatus(): void {
  mainWindow?.webContents.send('bounty:agent-status', { ...agentStatus });
}

// --- Persetujuan Bos (single-flight: satu dialog dalam satu waktu) --------
interface PendingApproval {
  requestId: string;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

let pendingApproval: PendingApproval | null = null;

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

/** Tampilkan dialog ke Bos di UI dan tunggu jawabannya. Timeout = ditolak. */
function waitForApproval(step: PlanStep, args: NmapArgs | NucleiArgs | SqlmapArgs): Promise<{ approved: boolean; approvalToken?: string }> {
  const toolName = `run_${step.tool}` as 'run_nmap' | 'run_nuclei' | 'run_sqlmap';
  // Target pengikat token = nilai yang sudah dinormalisasi validator
  // (nmap: host lowercase; nuclei/sqlmap: URL dengan trailing slash dsb.)
  // — BUKAN string mentah dari rencana, supaya hash approval di server
  // selalu cocok dengan boundArgs hasil validasi di sana.
  const boundTarget = 'targetUrl' in args ? args.targetUrl : args.target;
  return new Promise((resolve) => {
    const requestId = randomUUID();
    audit('approval.requested', { tool: toolName, target: boundTarget, args });
    agentStatus.executor = 'waiting-approval';
    emitAgentStatus();
    const timer = setTimeout(() => {
      if (pendingApproval?.requestId === requestId) pendingApproval = null;
      audit('approval.denied', { requestId, reason: 'timeout (5 menit tanpa jawaban)' });
      resolve({ approved: false });
    }, APPROVAL_TIMEOUT_MS);
    pendingApproval = {
      requestId,
      resolve: (approved: boolean) => {
        clearTimeout(timer);
        pendingApproval = null;
        audit(approved ? 'approval.granted' : 'approval.denied', { requestId, tool: toolName, target: boundTarget });
        resolve(
          approved
            ? { approved: true, approvalToken: approvalStore.issue(toolName, boundTarget, { ...args }) }
            : { approved: false },
        );
      },
      timer,
    };
    mainWindow?.webContents.send('bounty:approval-request', {
      requestId,
      stepId: step.id,
      tool: toolName,
      target: boundTarget,
      args: { ...args },
    });
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'BountySwarm — Local Bug Bounty Command Center',
    backgroundColor: '#0b0f14',
    webPreferences: {
      // --- Hardened Electron defaults (see header) ---
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: join(__dirname, 'preload.js'),
    },
  });

  // Never let renderer content open new windows / navigate away.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('http://localhost:5173') && !url.startsWith('file://')) event.preventDefault();
  });

  if (isDev) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL as string);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    void mainWindow.loadFile(join(__dirname, '../../dist-renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function hardenSession(): void {
  // Content-Security-Policy: no remote code, no inline eval in the app shell.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://localhost:5173 ws://localhost:5173;",
        ],
      },
    });
  });
  // Strip the Electron version from the user agent — less fingerprinting.
  session.defaultSession.setUserAgent('BountySwarm/0.1.0');
}

/** LLM untuk satu agen: prioritas provider agen itu, fallback otomatis. */
function llmFor(agentId: 'planner' | 'analyst' | 'reporter'): (prompt: string) => Promise<string> {
  return async (prompt) => {
    const { text } = await generateText(prompt, {
      priority: priorityFor(agentId),
      model: resolveOllamaModel(),
      maxTokens: agentId === 'reporter' ? 2048 : 1024,
      temperature: 0.2,
      getApiKey: (provider) => vault.getApiKey(provider),
    });
    return text;
  };
}

/** Dependensi Executor (persetujuan UI + pemanggilan MCP) — dipakai oleh
 *  `request-tool-run` (satu langkah) dan `run-full-scan` (semua langkah). */
function makeExecutorDeps(): {
  requestApproval: (s: PlanStep, args: NmapArgs | NucleiArgs | SqlmapArgs) => Promise<{ approved: boolean; approvalToken?: string }>;
  callTool: (toolName: string, args: Record<string, unknown>, approvalToken: string) => Promise<{ ok: boolean; openPorts?: ExecutorResult['openPorts']; nucleiFindings?: ExecutorResult['nucleiFindings']; sqlmapResult?: ExecutorResult['sqlmapResult']; rawOutput?: string; error?: string }>;
} {
  return {
    requestApproval: (s, args) => waitForApproval(s, args),
    callTool: async (toolName, args, approvalToken) => {
      const out = (await callMcpTool(mcpUrl, MCP_BEARER_TOKEN, toolName, { ...args, approvalToken })) as {
        error?: string;
        code?: string;
        params?: Record<string, string | number>;
        openPorts?: ExecutorResult['openPorts'];
        findings?: ExecutorResult['nucleiFindings'] | NonNullable<ExecutorResult['sqlmapResult']>['findings'];
        vulnerable?: boolean;
        rawOutput?: string;
      };
      if (out.error) return { ok: false, error: out.error, code: out.code, params: out.params };
      // Bentuk hasil MCP per tool: nmap -> {openPorts}; nuclei -> {findings};
      // sqlmap -> {vulnerable, findings}. Dipetakan ke bentuk ToolCallResult di sini.
      return {
        ok: true,
        openPorts: out.openPorts ?? [],
        nucleiFindings: toolName === 'run_nuclei' ? ((out.findings as ExecutorResult['nucleiFindings']) ?? []) : undefined,
        sqlmapResult:
          toolName === 'run_sqlmap'
            ? { vulnerable: out.vulnerable ?? false, findings: ((out.findings as NonNullable<ExecutorResult['sqlmapResult']>['findings']) ?? []) }
            : undefined,
        rawOutput: out.rawOutput ?? '',
      };
    },
  };
}

/**
 * Fase 11 — Dependensi Executor untuk run terjadwal. Persetujuan Bos sudah
 * diberikan saat jadwal dibuat/diaktifkan (target + tool terkunci di jadwal),
 * jadi token diterbitkan langsung dari ApprovalStore — tetap sekali pakai,
 * tetap terikat tool+target+args, tetap diverifikasi server MCP persis
 * seperti persetujuan interaktif. Tidak ada dialog UI di jalur ini.
 */
function makeScheduledExecutorDeps(scheduleId: string): ReturnType<typeof makeExecutorDeps> {
  const base = makeExecutorDeps();
  return {
    ...base,
    requestApproval: async (s, args) => {
      const toolName = `run_${s.tool}` as 'run_nmap' | 'run_nuclei' | 'run_sqlmap';
      const boundTarget = 'targetUrl' in args ? args.targetUrl : args.target;
      audit('approval.granted', { tool: toolName, target: boundTarget, scheduleId, preapproved: true });
      return { approved: true, approvalToken: approvalStore.issue(toolName, boundTarget, { ...args }) };
    },
  };
}

function auditExecutorResult(step: PlanStep, result: ExecutorResult): void {
  const toolName = `run_${step.tool}`;
  if (result.status === 'done') {
    audit('tool.called', { tool: toolName, target: step.target, openPorts: result.openPorts?.length ?? 0, findings: result.nucleiFindings?.length ?? result.sqlmapResult?.findings?.length ?? 0 });
  } else if (result.status === 'denied') {
    audit('tool.blocked_no_approval', { tool: toolName, target: step.target });
  } else if (result.status !== 'skipped') {
    audit('error', { tool: toolName, target: step.target, status: result.status, error: result.error ?? 'unknown' });
  }
}

/**
 * Gerbang scope (Fase 6): localhost/IP privat selalu lolos; domain publik
 * hanya lolos bila ada program yang mengizinkan host+tool itu. Dipanggil
 * SEBELUM persetujuan diminta — target di luar scope tidak pernah sampai
 * ke dialog persetujuan, apalagi ke tool.
 */
function scopeGate(target: string, tool: ScopeTool): { allowed: boolean; kind: 'local' | 'program' | 'denied'; program: string | null } {
  const check = checkScope(scopeFile.programs, hostOfTarget(target), tool);
  if (check.kind === 'local') return { allowed: true, kind: 'local', program: null };
  if (check.kind === 'program') return { allowed: true, kind: 'program', program: check.program.handle };
  return { allowed: false, kind: 'denied', program: null };
}

function scopeError(target: string, tool: ScopeTool): CodedError {
  return new CodedError('scope.outOfScope', { host: hostOfTarget(target), tool });
}

/** Validasi rencana yang dikirim renderer untuk `run-full-scan`. */
function validatePlanPayload(payload: unknown): { target: string; steps: PlanStep[] } {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CodedError('plan.invalid');
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.target !== 'string' || !isAllowedTarget(p.target)) {
    throw new CodedError('plan.invalidTarget');
  }
  if (!Array.isArray(p.steps) || p.steps.length === 0 || p.steps.length > 10) {
    throw new CodedError('plan.invalidSteps');
  }
  const steps: PlanStep[] = [];
  for (const raw of p.steps) {
    const s = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof s.id !== 'string' || typeof s.target !== 'string') {
      throw new CodedError('plan.invalidStep');
    }
    if (s.tool !== 'nmap' && s.tool !== 'nuclei' && s.tool !== 'sqlmap' && s.tool !== 'manual') {
      throw new CodedError('plan.unknownTool', { tool: String(s.tool ?? '') });
    }
    // nmap/manual: host; nuclei/sqlmap: URL (host-nya harus lolos).
    let stepTarget = s.target as string;
    if (s.tool === 'nuclei' || s.tool === 'sqlmap') {
      try {
        const u = new URL(stepTarget);
        if (!isAllowedTarget(u.hostname)) throw new CodedError('plan.hostNotAllowed');
      } catch {
        throw new CodedError('plan.invalidTargetUrl');
      }
    } else {
      if (!isAllowedTarget(stepTarget)) throw new CodedError('plan.invalidStep');
      stepTarget = stepTarget.toLowerCase();
    }
    steps.push({
      id: s.id,
      title: typeof s.title === 'string' ? s.title : t(currentLang, 'main.planStepFallback', { id: s.id }),
      tool: s.tool,
      target: stepTarget,
      requiresApproval: true,
      ...(s.tool === 'nuclei' && typeof s.templates === 'string' && s.templates.trim() && s.templates.length <= 500 && !s.templates.includes('..')
        ? { templates: s.templates.trim() }
        : {}),
    });
  }
  return { target: (p.target as string).toLowerCase(), steps };
}

/** --- IPC: the ONLY bridge between renderer and main. All inputs validated. --- */

/**
 * Fase 20 — Pembaruan otomatis via electron-updater (GitHub Releases
 * mybooam/bountyswarm). Boss-first: autoDownload mati (Bos menekan
 * "Unduh" sendiri) dan pemasangan hanya terjadi saat Bos menekan
 * "Pasang & Restart". Pemeriksaan di mode dev selalu gagal dengan
 * pesan yang jelas — updater hanya bekerja di build paket.
 */
function setupAutoUpdater(): void {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;

  const push = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bounty:update-status', { ...updateState });
  };
  const apply = (event: UpdateEvent) => {
    updateState = applyUpdateEvent(updateState, event);
    push();
  };

  autoUpdater.on('checking-for-update', () => apply({ type: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    apply({ type: 'available', version: info.version });
    audit('update.available', { version: info.version });
  });
  autoUpdater.on('update-not-available', () => apply({ type: 'not-available' }));
  autoUpdater.on('download-progress', (p) => apply({ type: 'progress', percent: p.percent }));
  autoUpdater.on('update-downloaded', (info) => {
    apply({ type: 'downloaded' });
    audit('update.downloaded', { version: info.version });
  });
  autoUpdater.on('error', (err) => {
    apply({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    audit('update.check_failed', { error: err instanceof Error ? err.message : String(err) });
  });
}

/**
 * Fase 25 — Daftarkan handler IPC dengan terjemahan error: CodedError
 * diterjemahkan ke bahasa aktif sebelum dilempar ke renderer; error lain
 * diteruskan apa adanya (pesan upstream berbahasa Inggris).
 */
function ipc(channel: string, handler: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (...args: any[]) => {
    try {
      return await handler(...args);
    } catch (e) {
      throw translateIpcError(e, currentLang);
    }
  });
}

function registerIpc(): void {
  ipc('bounty:save-api-key', async (_event, provider: unknown, apiKey: unknown) => {
    if (!isSupportedProvider(provider)) throw new CodedError('provider.unknown');
    if (typeof apiKey !== 'string') throw new CodedError('apikey.notString');
    try {
      await vault.saveApiKey(provider, apiKey);
      audit('key.saved', { provider });
      return { ok: true };
    } catch (err) {
      audit('key.save_failed', { provider, error: err instanceof Error ? err.message : 'unknown' });
      throw err;
    }
  });

  ipc('bounty:delete-api-key', async (_event, provider: unknown) => {
    if (!isSupportedProvider(provider)) throw new CodedError('provider.unknown');
    await vault.deleteApiKey(provider);
    audit('key.deleted', { provider });
    return { ok: true };
  });

  ipc('bounty:get-api-key-status', async () => {
    const configured = await vault.listConfiguredProviders();
    return { configured, encryptionAvailable: true } as { configured: ApiProvider[]; encryptionAvailable: boolean };
  });

  /** Fase 6 — Scope program: baca/simpan file scope.json (main only). */
  ipc('bounty:get-scope', async () => ({ ...scopeFile, programs: [...scopeFile.programs] }));

  ipc('bounty:save-scope', async (_event, input: unknown) => {
    try {
      scopeFile = await saveScope(app.getPath('userData'), input);
      audit('scope.saved', { programs: scopeFile.programs.length });
      return { ok: true, scope: scopeFile };
    } catch (err) {
      audit('scope.save_failed', { error: err instanceof Error ? err.message : 'unknown' });
      throw err;
    }
  });

  /** Fase 7 — Ekspor scope ke file JSON pilihan Bos (dialog simpan). */
  ipc('bounty:export-scope', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t(currentLang, 'dialog.exportScope'),
      defaultPath: 'bountyswarm-scope.json',
      filters: [{ name: 'BountySwarm Scope (JSON)', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    await writeFile(filePath, JSON.stringify(scopeFile, null, 2) + '\n', 'utf-8');
    audit('scope.exported', { programs: scopeFile.programs.length, file: filePath.split(/[\\/]/).pop() ?? '' });
    return { ok: true, path: filePath };
  });

  /** Fase 7 — Impor scope dari file JSON (divalidasi penuh sebelum disimpan). */
  ipc('bounty:import-scope', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t(currentLang, 'dialog.importScope'),
      properties: ['openFile'],
      filters: [{ name: 'BountySwarm Scope (JSON)', extensions: ['json'] }],
    });
    if (canceled || filePaths.length === 0) return { ok: false, cancelled: true };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePaths[0], 'utf-8')) as unknown;
    } catch {
      throw new CodedError('scope.invalidJson');
    }
    try {
      scopeFile = await saveScope(app.getPath('userData'), parsed);
    } catch (err) {
      if (err instanceof CodedError) throw err;
      throw new CodedError('scope.importFailed', { detail: err instanceof Error ? err.message : 'scope tidak valid.' });
    }
    audit('scope.imported', { programs: scopeFile.programs.length });
    return { ok: true, scope: scopeFile };
  });

  /** Fase 7 — Status template Nuclei (bawaan vs resmi). */
  ipc('bounty:get-nuclei-templates-status', async () => getTemplatesStatus());

  /** Fase 7 — Unduh/perbarui template resmi. Satu unduhan dalam satu waktu. */
  let templatesUpdating = false;
  ipc('bounty:update-nuclei-templates', async () => {
    if (templatesUpdating) throw new CodedError('templates.updateInProgress');
    templatesUpdating = true;
    try {
      const result = await updateOfficialTemplates();
      const status = await getTemplatesStatus();
      audit('templates.updated', { officialCount: status.officialCount, officialVersion: status.officialVersion ?? '' });
      return { ok: true, status, output: result.output };
    } catch (err) {
      audit('templates.update_failed', { error: err instanceof Error ? err.message : 'unknown' });
      throw err;
    } finally {
      templatesUpdating = false;
    }
  });

  ipc('bounty:get-agent-status', () => ({ ...agentStatus }));

  ipc('bounty:get-ollama-status', async () => checkOllamaStatus());

  ipc('bounty:resolve-approval', async (_event, requestId: unknown, approved: unknown) => {
    if (typeof requestId !== 'string' || typeof approved !== 'boolean') throw new CodedError('approval.invalidArgs');
    if (!pendingApproval || pendingApproval.requestId !== requestId) throw new CodedError('approval.notFound');
    pendingApproval.resolve(approved);
    return { ok: true };
  });

  /**
   * Fase 3/5 `requestToolRun`: Bos menekan "Jalankan" pada satu langkah
   * rencana → Executor meminta persetujuan (dialog UI) → kalau disetujui,
   * tool dipanggil lewat MCP server (Bearer + approvalToken sekali pakai)
   * → hasil kembali ke UI. Kalau ditolak/timeout, tool TIDAK dipanggil.
   */
  ipc('bounty:request-tool-run', async (_event, payload: unknown): Promise<ExecutorResult> => {
    if (!mcpUrl) throw new CodedError('mcp.notRunning');
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new CodedError('toolrun.invalidArgs');
    const { stepId, tool, target } = payload as Record<string, unknown>;
    if (tool !== 'run_nmap' && tool !== 'run_nuclei' && tool !== 'run_sqlmap') {
      throw new CodedError('toolrun.unknownTool', { tool: String(tool ?? '') });
    }
    if (typeof stepId !== 'string' || typeof target !== 'string') {
      throw new CodedError('toolrun.invalidStep');
    }
    const toolShort = (tool as string).replace('run_', '') as 'nmap' | 'nuclei' | 'sqlmap';
    // Validasi target per tool (nuclei/sqlmap: URL; nmap: host).
    try {
      if (toolShort === 'nuclei') validateNucleiArgs({ targetUrl: target });
      else if (toolShort === 'sqlmap') validateSqlmapArgs({ targetUrl: target });
      else if (!isAllowedTarget(target)) throw new CodedError('toolrun.targetInvalid');
    } catch (e) {
      if (e instanceof CodedError) throw e;
      throw new CodedError('toolrun.targetInvalid');
    }
    // Gerbang scope — sebelum persetujuan diminta.
    const gate = scopeGate(target, toolShort);
    if (!gate.allowed) {
      audit('tool.blocked_out_of_scope', { tool: tool as string, target });
      throw scopeError(target, toolShort);
    }
    if (pendingApproval) throw new CodedError('approval.pendingExists');
    const title =
      toolShort === 'nmap'
        ? t(currentLang, 'main.stepTitleNmap', { target })
        : toolShort === 'nuclei'
          ? t(currentLang, 'main.stepTitleNuclei', { target })
          : t(currentLang, 'main.stepTitleSqlmap', { target });
    const step: PlanStep = { id: stepId, title, tool: toolShort, target, requiresApproval: true };
    agentStatus.executor = 'working';
    emitAgentStatus();
    try {
      const result = await runExecutorStep(step, makeExecutorDeps(), currentLang);
      auditExecutorResult(step, result);
      agentStatus.executor = result.status === 'done' ? 'done' : 'idle';
      emitAgentStatus();
      return result;
    } catch (err) {
      agentStatus.executor = 'idle';
      emitAgentStatus();
      throw err;
    }
  });

  /**
   * Pipeline full-scan (Fase 4): Executor → Analyst → Reporter, lalu rekam
   * ke riwayat + notifikasi. Dipakai dua jalur:
   * - interaktif (`bounty:run-full-scan`): tiap langkah minta persetujuan Bos di UI;
   * - terjadwal (Fase 11): persetujuan sudah diberikan saat jadwal dibuat,
   *   token diterbitkan langsung dari ApprovalStore.
   * Langkah ditolak/gagal dilewati; Analyst tetap bekerja dari hasil yang ada.
   * Hanya satu pipeline berjalan dalam satu waktu (guard pipelineRunning).
   */
  async function runScanPipeline(
    target: string,
    toolSteps: PlanStep[],
    opts: { approval: 'interactive' | 'preapproved'; scheduleId?: string; scheduleName?: string },
  ): Promise<{ ok: boolean; target: string; executorResults: ExecutorResult[]; analysis: AnalysisResult; report: ReportResult }> {
    if (pipelineRunning) throw new CodedError('scan.alreadyRunning');
    if (!mcpUrl) throw new CodedError('mcp.notRunning');
    pipelineRunning = true;
    try {
      return await runScanPipelineInner(target, toolSteps, opts);
    } finally {
      pipelineRunning = false;
    }
  }

  async function runScanPipelineInner(
    target: string,
    toolSteps: PlanStep[],
    opts: { approval: 'interactive' | 'preapproved'; scheduleId?: string; scheduleName?: string },
  ): Promise<{ ok: boolean; target: string; executorResults: ExecutorResult[]; analysis: AnalysisResult; report: ReportResult }> {
    const executorResults: ExecutorResult[] = [];
    const deps = opts.approval === 'preapproved' ? makeScheduledExecutorDeps(opts.scheduleId ?? '') : makeExecutorDeps();

    agentStatus.executor = 'working';
    emitAgentStatus();
    mainWindow?.webContents.send('bounty:pipeline-stage', { stage: 'executor', detail: t(currentLang, 'pipeline.toolSteps', { n: toolSteps.length }) });
    for (const step of toolSteps) {
      const gate = scopeGate(step.target, step.tool as ScopeTool);
      if (!gate.allowed) {
        const se = scopeError(step.target, step.tool as ScopeTool);
        const denied: ExecutorResult = {
          status: 'denied',
          stepId: step.id,
          ok: false,
          error: errorMessage(se.code, currentLang, se.params),
        };
        audit('tool.blocked_out_of_scope', { tool: `run_${step.tool}`, target: step.target });
        executorResults.push(denied);
        mainWindow?.webContents.send('bounty:pipeline-stage', {
          stage: 'executor',
          detail: t(currentLang, 'pipeline.stepDeniedScope', { title: step.title }),
        });
        continue;
      }
      const result = await runExecutorStep(step, deps, currentLang);
      auditExecutorResult(step, result);
      executorResults.push(result);
      mainWindow?.webContents.send('bounty:pipeline-stage', {
        stage: 'executor',
        detail: t(currentLang, 'pipeline.stepStatus', { title: step.title, status: result.status }),
      });
    }
    agentStatus.executor = 'done';
    emitAgentStatus();

    const toolInputs: ToolResultInput[] = executorResults.map((r) => {
      const step = toolSteps.find((s) => s.id === r.stepId) as PlanStep;
      return {
        stepId: r.stepId,
        tool: `run_${step.tool}`,
        target: step.target,
        status: r.status,
        openPorts: r.openPorts ?? [],
        nucleiFindings: r.nucleiFindings,
        sqlmapResult: r.sqlmapResult,
        rawOutput: r.rawOutput,
      };
    });

    agentStatus.analyst = 'working';
    emitAgentStatus();
    mainWindow?.webContents.send('bounty:pipeline-stage', { stage: 'analyst', detail: t(currentLang, 'pipeline.verifying') });
    const analysis: AnalysisResult = await runAnalystTask(toolInputs, llmFor('analyst'));
    audit('analyst.completed', { target, findings: analysis.findings.length, source: analysis.source });
    agentStatus.analyst = 'done';
    emitAgentStatus();

    agentStatus.reporter = 'working';
    emitAgentStatus();
    mainWindow?.webContents.send('bounty:pipeline-stage', { stage: 'reporter', detail: t(currentLang, 'pipeline.writingReport') });
    const report: ReportResult = await runReporterTask(analysis.findings, target, llmFor('reporter'));
    audit('reporter.completed', { target, source: report.source });
    agentStatus.reporter = 'done';
    emitAgentStatus();
    mainWindow?.webContents.send('bounty:pipeline-stage', { stage: 'done', detail: t(currentLang, 'pipeline.done', { n: analysis.findings.length }) });

    // Fase 8 — Rekam full-scan ke riwayat (best-effort: kegagalan pencatatan
    // tidak boleh menggagalkan scan yang sudah selesai).
    try {
      let program: string | null = null;
      for (const step of toolSteps) {
        const g = scopeGate(step.target, step.tool as ScopeTool);
        if (g.kind === 'program' && g.program) {
          program = g.program;
          break;
        }
      }
      const record: ScanRecord = {
        id: randomUUID(),
        createdAt: Date.now(),
        target,
        program,
        scheduleId: opts.scheduleId ?? null,
        source: report.source,
        steps: executorResults.map((r) => {
          const step = toolSteps.find((s) => s.id === r.stepId) as PlanStep;
          return {
            stepId: r.stepId,
            tool: step.tool,
            target: step.target,
            status: r.status === 'done' ? 'ok' : r.status === 'denied' ? 'denied' : 'error',
          };
        }),
        findings: analysis.findings.map((f) => ({ title: f.title, severity: f.severity, confidence: f.confidence })),
        discarded: analysis.discarded.map((d) => ({ title: d.title, reason: d.reason })),
        reportMarkdown: report.markdown,
      };
      await appendScan(app.getPath('userData'), record);
      audit('scan.recorded', { scanId: record.id, target, findings: record.findings.length });
    } catch (err) {
      audit('scan.record_failed', { target, error: err instanceof Error ? err.message : 'unknown' });
    }

    // Fase 9 — Notifikasi OS saat full-scan selesai (bila diaktifkan di
    // Pengaturan dan didukung OS). Klik notifikasi → fokus ke jendela.
    if (appSettings.notificationsEnabled && Notification.isSupported()) {
      const order = ['critical', 'high', 'medium', 'low', 'info'];
      const top = analysis.findings.map((f) => f.severity).sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
      const note = new Notification({
        title: opts.approval === 'preapproved' ? t(currentLang, 'notify.scheduledTitle') : t(currentLang, 'notify.scanTitle'),
        body: `${opts.scheduleName ? t(currentLang, 'notify.schedulePrefix', { name: opts.scheduleName }) : ''}${t(currentLang, 'notify.scanBody', { target, n: analysis.findings.length })}${top ? t(currentLang, 'notify.scanBodyTop', { top }) : ''}.`,
      });
      note.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      });
      note.show();
      audit('notification.shown', { target, findings: analysis.findings.length });
    }

    return { ok: true, target, executorResults, analysis, report };
  }

  /** Fase 4 `run-full-scan` (interaktif): validasi rencana lalu pipeline. */
  ipc('bounty:run-full-scan', async (_event, payload: unknown) => {
    const plan = validatePlanPayload(payload);
    return runScanPipeline(plan.target, plan.steps.filter((s) => s.tool !== 'manual'), { approval: 'interactive' });
  });

  /**
   * Fase 4 `submit-report`: Bos menyetujui draf di Inbox. SIMULASI
   * pengiriman (dicatat di audit log). Untuk pengiriman sungguhan ke
   * HackerOne, pakai `submit-report-hackerone` (Fase 5).
   */
  ipc('bounty:submit-report', async (_event, markdown: unknown) => {
    if (typeof markdown !== 'string' || markdown.trim().length < 50 || markdown.length > 100_000) {
      throw new CodedError('report.invalidLength');
    }
    audit('report.submitted', { simulated: true, length: markdown.length });
    return { ok: true, simulated: true };
  });

  /**
   * Fase 5 — HackerOne. Kredensial (username + API token) disimpan
   * terenkripsi di KeyVault sebagai JSON di bawah provider 'hackerone'.
   * Token TIDAK PERNAH dikirim ke renderer.
   */
  ipc('bounty:save-hackerone', async (_event, username: unknown, token: unknown) => {
    if (typeof username !== 'string' || typeof token !== 'string') throw new CodedError('h1.invalidCredsType');
    const u = username.trim();
    const t = token.trim();
    if (u.length < 2 || u.length > 100) throw new CodedError('h1.invalidUsername');
    if (t.length < 8 || t.length > 512) throw new CodedError('h1.invalidToken');
    try {
      await vault.saveApiKey('hackerone', serializeHackerOneCredentials({ username: u, token: t }));
      audit('key.saved', { provider: 'hackerone' });
      return { ok: true };
    } catch (err) {
      audit('key.save_failed', { provider: 'hackerone', error: err instanceof Error ? err.message : 'unknown' });
      throw err;
    }
  });

  ipc('bounty:delete-hackerone', async () => {
    await vault.deleteApiKey('hackerone');
    audit('key.deleted', { provider: 'hackerone' });
    return { ok: true };
  });

  ipc('bounty:get-hackerone-status', async () => {
    const stored = await vault.getApiKey('hackerone').catch(() => null);
    if (!stored) return { configured: false, username: null };
    try {
      const creds = parseHackerOneCredentials(stored);
      return { configured: true, username: creds.username };
    } catch {
      return { configured: false, username: null };
    }
  });

  /** Fase 22 — Impor laporan Bos dari HackerOne (read-only, GET /v1/hackers/me/reports). */
  ipc('bounty:get-hackerone-reports', async () => {
    return loadHackerOneReports(app.getPath('userData'));
  });
  ipc('bounty:import-hackerone-reports', async () => {
    const stored = await vault.getApiKey('hackerone').catch(() => null);
    const creds = parseHackerOneCredentials(stored);
    try {
      const reports = await listMyReports(creds);
      const file = await saveHackerOneReports(app.getPath('userData'), { importedAt: Date.now(), reports });
      audit('hackerone.imported', { count: file.reports.length });
      return { ok: true, importedAt: file.importedAt, reports: file.reports };
    } catch (err) {
      audit('hackerone.import_failed', { error: err instanceof Error ? err.message : 'unknown' });
      throw err;
    }
  });
  /** Fase 22 — Buka satu laporan di browser (hanya URL laporan HackerOne). */
  ipc('bounty:open-hackerone-report', async (_event, url: unknown) => {
    if (typeof url !== 'string' || !/^https:\/\/hackerone\.com\/reports\/\d+$/.test(url)) {
      throw new CodedError('h1.invalidReportUrl');
    }
    await shell.openExternal(url);
    return { ok: true };
  });

  ipc('bounty:submit-report-hackerone', async (_event, payload: unknown) => {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new CodedError('h1.invalidSubmitArgs');
    }
    const { teamHandle, title, markdown, severityRating, attachmentPaths } = payload as Record<string, unknown>;
    if (typeof teamHandle !== 'string' || typeof title !== 'string' || typeof markdown !== 'string') {
      throw new CodedError('h1.invalidSubmitFields');
    }
    const severities: HackerOneSeverity[] = ['none', 'low', 'medium', 'high', 'critical'];
    const severity: HackerOneSeverity = severities.includes(severityRating as HackerOneSeverity)
      ? (severityRating as HackerOneSeverity)
      : 'medium';
    const stored = await vault.getApiKey('hackerone').catch(() => null);
    const creds = parseHackerOneCredentials(stored);

    // Fase 8 — Lampiran: baca file dari path yang dipilih Bos lewat dialog.
    let files: AttachmentFile[] = [];
    if (attachmentPaths !== undefined) {
      if (!Array.isArray(attachmentPaths) || attachmentPaths.some((p) => typeof p !== 'string')) {
        throw new CodedError('h1.invalidAttachmentPaths');
      }
      if (attachmentPaths.length > MAX_ATTACHMENTS) {
        throw new CodedError('h1.tooManyAttachments', { max: MAX_ATTACHMENTS });
      }
      files = [];
      for (const p of attachmentPaths as string[]) {
        const info = await stat(p).catch(() => null);
        if (!info || !info.isFile()) throw new CodedError('h1.attachmentNotFound', { name: basename(p) });
        if (info.size > MAX_ATTACHMENT_BYTES) {
          throw new CodedError('h1.attachmentTooLarge', { name: basename(p), max: MAX_ATTACHMENT_BYTES / 1_048_576 });
        }
        files.push({ fileName: basename(p), data: await readFile(p) });
      }
    }

    const input = { teamHandle, title, vulnerabilityInformation: markdown, severityRating: severity };
    if (files.length === 0) {
      const result = await submitToHackerOne(creds, input);
      audit('report.submitted', { simulated: false, hackerone: true, reportId: result.reportId, teamHandle: teamHandle.slice(0, 100) });
      return { ok: true, simulated: false, reportId: result.reportId, url: result.url, attachmentIds: [], failedAttachments: [], attachmentsSkipped: false };
    }
    const result = await submitToHackerOneWithAttachments(creds, input, files);
    if (result.attachmentsSkipped) {
      audit('report.attachments_skipped', { reportId: result.reportId, failed: result.failedAttachments.length });
    } else if (result.attachmentIds.length > 0) {
      audit('report.attachments_uploaded', { reportId: result.reportId, count: result.attachmentIds.length, failed: result.failedAttachments.length });
    }
    audit('report.submitted', { simulated: false, hackerone: true, reportId: result.reportId, teamHandle: teamHandle.slice(0, 100), attachmentIds: result.attachmentIds.length });
    return {
      ok: true,
      simulated: false,
      reportId: result.reportId,
      url: result.url,
      attachmentIds: result.attachmentIds,
      failedAttachments: result.failedAttachments,
      attachmentsSkipped: result.attachmentsSkipped,
    };
  });

  /**
   * Fase 8 — Pilih lampiran laporan (dialog sistem, multi-file).
   * Mengembalikan path + nama + ukuran; file yang terlalu besar
   * dilaporkan di `skipped` dan tidak ikut dipilih.
   */
  ipc('bounty:pick-attachments', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t(currentLang, 'dialog.pickAttachments'),
      properties: ['openFile', 'multiSelections'],
    });
    if (canceled || filePaths.length === 0) return { ok: false, cancelled: true, files: [], skipped: [] };
    const files: Array<{ path: string; name: string; size: number }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    for (const p of filePaths) {
      const info = await stat(p).catch(() => null);
      if (!info || !info.isFile()) {
        skipped.push({ name: basename(p), reason: t(currentLang, 'main.attachmentNotAFile') });
        continue;
      }
      if (info.size > MAX_ATTACHMENT_BYTES) {
        skipped.push({ name: basename(p), reason: t(currentLang, 'main.attachmentTooBigReason', { max: MAX_ATTACHMENT_BYTES / 1_048_576 }) });
        continue;
      }
      files.push({ path: p, name: basename(p), size: info.size });
    }
    if (files.length > MAX_ATTACHMENTS) {
      const extra = files.splice(MAX_ATTACHMENTS);
      for (const f of extra) skipped.push({ name: f.name, reason: t(currentLang, 'main.attachmentOverLimit', { max: MAX_ATTACHMENTS }) });
    }
    return { ok: true, files, skipped };
  });

  /** Fase 8 — Riwayat scan: baca + hapus satu entri. */
  ipc('bounty:get-scan-history', async () => loadHistory(app.getPath('userData')));
  ipc('bounty:delete-scan', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) throw new CodedError('history.invalidId');
    const kept = await deleteScan(app.getPath('userData'), id);
    audit('scan.deleted', { scanId: id });
    return { ok: true, history: kept };
  });

  /** Fase 9 — Pengaturan aplikasi (notifikasi, dst). */
  ipc('bounty:get-settings', async () => ({ ...appSettings }));
  ipc('bounty:save-settings', async (_event, input: unknown) => {
    appSettings = await saveSettings(app.getPath('userData'), input);
    currentLang = appSettings.language;
    audit('settings.saved', { notificationsEnabled: appSettings.notificationsEnabled });
    return { ok: true, settings: { ...appSettings } };
  });

  /** Fase 20 — Pembaruan aplikasi (GitHub Releases). Pemasangan hanya lewat tombol Bos. */
  ipc('bounty:get-update-state', async () => ({ ...updateState }));
  ipc('bounty:check-for-updates', async () => {
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // Kegagalan sudah dicatat lewat event 'error' + status 'error'.
    }
    return { ...updateState };
  });
  ipc('bounty:download-update', async () => {
    if (updateState.status !== 'available') throw new CodedError('update.nothingToDownload');
    try {
      await autoUpdater.downloadUpdate();
    } catch {
      // Kegagalan sudah dicatat lewat event 'error' + status 'error'.
    }
    return { ...updateState };
  });
  ipc('bounty:install-update', async () => {
    if (updateState.status !== 'downloaded') throw new CodedError('update.nothingDownloaded');
    audit('update.installed', { version: updateState.availableVersion ?? '?' });
    autoUpdater.quitAndInstall();
    return { ok: true };
  });

  /**
   * Fase 9 — Ekspor draf laporan ke file (Markdown atau PDF).
   * PDF dirender dari HTML di jendela tersembunyi (printToPDF bawaan).
   */
  ipc('bounty:export-report', async (_event, payload: unknown) => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new CodedError('report.invalidArgs');
    }
    const { markdown, title, format } = payload as Record<string, unknown>;
    if (typeof markdown !== 'string' || markdown.trim().length < 50 || markdown.length > 100_000) {
      throw new CodedError('report.invalidLength');
    }
    if (format !== 'md' && format !== 'pdf') throw new CodedError('report.invalidFormat');
    const safeTitle = typeof title === 'string' && title.trim() ? title : 'Laporan Bug Bounty';
    const baseName = sanitizeExportFilename(safeTitle);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: format === 'pdf' ? t(currentLang, 'dialog.exportReportPdf') : t(currentLang, 'dialog.exportReportMd'),
      defaultPath: `${baseName}.${format}`,
      filters:
        format === 'pdf'
          ? [{ name: 'PDF', extensions: ['pdf'] }]
          : [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    if (format === 'pdf') {
      const pdf = await renderReportPdf(markdown, safeTitle);
      await writeFile(filePath, pdf);
    } else {
      await writeMarkdownFile(filePath, markdown);
    }
    audit('report.exported', { format, length: markdown.length });
    return { ok: true, path: filePath };
  });

  /**
   * Fase 14 — Ekspor SELURUH riwayat scan ke CSV (satu baris per temuan;
   * scan tanpa temuan tetap muncul satu baris). File ditulis main process
   * lewat dialog simpan sistem; riwayat dibaca dari scans.json.
   */
  ipc('bounty:export-history-csv', async (_event, scanIds: unknown) => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const all = await loadHistory(app.getPath('userData'));
    // Fase 15: bila renderer mengirim daftar ID (hasil pencarian), hanya
    // entri itu yang diekspor; tanpa ID, seluruh riwayat diekspor.
    const history =
      Array.isArray(scanIds) && scanIds.length > 0 ? all.filter((r) => (scanIds as unknown[]).includes(r.id)) : all;
    const csv = historyToCsv(history);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t(currentLang, 'dialog.exportHistoryCsv'),
      defaultPath: csvFilename(),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    await writeFile(filePath, csv, 'utf-8');
    audit('history.exported', { scans: history.length, bytes: Buffer.byteLength(csv, 'utf-8') });
    return { ok: true, path: filePath, scans: history.length };
  });

  /**
   * Fase 18 — Cadangkan semua data (scope, riwayat, jadwal, pengaturan,
   * audit log) ke satu file JSON. Kunci API TIDAK ikut (safeStorage,
   * terikat mesin ini).
   */
  ipc('bounty:export-backup', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { parts, warnings } = await readBackupParts(app.getPath('userData'));
    const backup = buildBackupFile(parts);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t(currentLang, 'dialog.exportBackup'),
      defaultPath: backupFilename(),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    await writeFile(filePath, JSON.stringify(backup, null, 2) + '\n', 'utf-8');
    audit('backup.exported', { scans: parts.scans.length, schedules: parts.schedules.length, warnings: warnings.length });
    return {
      ok: true,
      path: filePath,
      counts: { scans: parts.scans.length, schedules: parts.schedules.length, programs: parts.scope.programs.length, auditLines: parts.auditLog.length },
      warnings,
    };
  });

  /**
   * Fase 21 — Ekspor audit log ke file (JSONL atau CSV). Menyalin isi
   * log apa adanya; mengekspor tidak menghapus atau mengubah log.
   * Baris yang tidak bisa diparse dilewati dan dilaporkan (skipped).
   */
  ipc('bounty:get-audit-log-info', async () => {
    const { lines, parsed } = await readAuditLog(app.getPath('userData'));
    return { ...auditLogInfo(parsed), skipped: lines.length - parsed.length };
  });
  ipc('bounty:export-audit-log', async (_event, format: unknown) => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const fmt: AuditExportFormat = format === 'csv' ? 'csv' : 'jsonl';
    const { lines, parsed } = await readAuditLog(app.getPath('userData'));
    const content = auditLogToFormat(parsed, fmt);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t(currentLang, 'dialog.exportAuditLog'),
      defaultPath: auditLogFilename(new Date(), fmt),
      filters: fmt === 'csv' ? [{ name: 'CSV', extensions: ['csv'] }] : [{ name: 'JSON Lines', extensions: ['jsonl'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    await writeFile(filePath, content, 'utf-8');
    audit('audit.exported', { format: fmt, lines: parsed.length, skipped: lines.length - parsed.length });
    return { ok: true, path: filePath, lines: parsed.length, skipped: lines.length - parsed.length };
  });

  /**
   * Fase 18 — Pulihkan dari file cadangan. Semua bagian divalidasi
   * DULU; bila ada yang tidak valid, tidak ada yang ditulis.
   * Audit log dari cadangan ditambahkan (bukan mengganti).
   */
  ipc('bounty:import-backup', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t(currentLang, 'dialog.importBackup'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (canceled || filePaths.length === 0) return { ok: false, cancelled: true };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePaths[0], 'utf-8')) as unknown;
    } catch {
      audit('backup.restore_failed', { reason: 'invalid_json' });
      return { ok: false, errors: [errorMessage('backup.invalidJson', currentLang)] };
    }
    const validation = validateBackupFile(parsed, currentLang);
    if (!validation.ok) {
      audit('backup.restore_failed', { reason: 'validation', errors: validation.errors.length });
      return { ok: false, errors: validation.errors };
    }
    const backup = validation.backup;
    const userData = app.getPath('userData');
    scopeFile = await saveScope(userData, backup.scope);
    const savedScans = await saveHistory(userData, backup.scans);
    schedules = await saveSchedules(userData, backup.schedules);
    appSettings = await saveSettings(userData, backup.settings);
    currentLang = appSettings.language;
    const existing = await readAuditLog(userData);
    const toAppend = auditLinesToAppend(existing.lines, backup.auditLog);
    const auditAppended = await appendAuditLines(userData, toAppend);
    audit('backup.restored', { scans: savedScans.length, schedules: schedules.length, auditAppended });
    return {
      ok: true,
      restored: { scans: savedScans.length, schedules: schedules.length, programs: scopeFile.programs.length, auditAppended },
    };
  });

  /**
   * Fase 27 — Ekspor/impor file tema (tampilan saja: tema global +
   * aksen + tema per-panel). Bahasa tidak ikut (bukan visual).
   * Impor atomic: seluruh isi divalidasi dulu sebelum menulis apa pun.
   */
  ipc('bounty:export-theme', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const file = buildThemeFile(appSettings);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t(currentLang, 'dialog.exportTheme'),
      defaultPath: themeFilename(new Date()),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    await writeFile(filePath, JSON.stringify(file, null, 2) + '\n', 'utf-8');
    audit('theme.exported', {
      theme: appSettings.theme,
      accent: appSettings.accent.kind === 'preset' ? appSettings.accent.preset : 'custom',
    });
    return { ok: true, path: filePath };
  });
  ipc('bounty:import-theme', async () => {
    if (!mainWindow) throw new CodedError('app.windowNotReady');
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t(currentLang, 'dialog.importTheme'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (canceled || filePaths.length === 0) return { ok: false, cancelled: true };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(filePaths[0], 'utf-8')) as unknown;
    } catch {
      audit('theme.import_failed', { reason: 'invalid_json' });
      return { ok: false, errors: [errorMessage('theme.invalidJson', currentLang)] };
    }
    const validation = validateThemeFile(parsed, currentLang);
    if (!validation.ok) {
      audit('theme.import_failed', { reason: 'validation', errors: validation.errors.length });
      return { ok: false, errors: validation.errors };
    }
    const theme = validation.theme;
    appSettings = await saveSettings(app.getPath('userData'), {
      ...appSettings,
      theme: theme.theme,
      accent: theme.accent,
      panelThemes: theme.panelThemes,
      highContrast: theme.highContrast ?? 'auto',
      fontSize: theme.fontSize ?? 'medium',
    });
    currentLang = appSettings.language;
    audit('theme.imported', {
      theme: theme.theme,
      accent: theme.accent.kind === 'preset' ? theme.accent.preset : 'custom',
    });
    return { ok: true, settings: { ...appSettings }, path: filePaths[0] };
  });

  /**
   * Fase 2 `executeCommand`: Planner kini memanggil Ollama lokal lewat
   * router + crew. Jika Ollama mati / timeout / output bukan JSON,
   * crew jatuh ke template lokal Fase 1 dan `source` menjelaskan itu —
   * Bos selalu tahu rencana ini dibuat oleh mesin mana. Perintah ini
   * TIDAK menjalankan tool — tool dijalankan lewat `request-tool-run`
   * (Fase 3), satu langkah dalam satu waktu, di balik persetujuan.
   */
  ipc('bounty:execute-command', async (_event, command: unknown) => {
    if (!isValidCommand(command)) {
      throw new CodedError('app.commandInvalid');
    }
    const text = (command as string).trim();
    audit('boss.command', { command: text.slice(0, 500) });
    agentStatus.planner = 'working';
    mainWindow?.webContents.send('bounty:agent-status', { ...agentStatus });
    try {
      const { plan, source, fallbackReason } = await runPlannerTask(text, llmFor('planner'));
      if (source === 'template-fallback') {
        audit('planner.llm_failed', { error: fallbackReason ?? 'unknown' });
      }
      audit('planner.plan_created', { command: text.slice(0, 200), steps: plan.steps.length, source });
      agentStatus.planner = 'done';
      mainWindow?.webContents.send('bounty:agent-status', { ...agentStatus });
      // Info scope per langkah — supaya UI bisa memberi badge "dalam scope /
      // lokal / di luar scope" sebelum Bos menekan Jalankan.
      const scope = plan.steps.map((s) => {
        if (s.tool === 'manual') return { stepId: s.id, allowed: true, kind: 'manual' as const, program: null as string | null };
        const gate = scopeGate(s.target, s.tool as ScopeTool);
        return { stepId: s.id, allowed: gate.allowed, kind: gate.kind, program: gate.program };
      });
      return {
        ok: true,
        plan,
        source,
        scope,
        note:
          source === 'llm'
            ? t(currentLang, 'main.planNoteLlm')
            : t(currentLang, 'main.planNoteFallback', { reason: fallbackReason ?? t(currentLang, 'main.unknownReason') }),
      };
    } catch (err) {
      agentStatus.planner = 'idle';
      mainWindow?.webContents.send('bounty:agent-status', { ...agentStatus });
      throw err;
    }
  });

  /**
   * Fase 11 — Jadwal scan berkala. Tick tiap 60 detik: jadwal yang jatuh
   * tempo dijalankan lewat pipeline yang sama dengan full-scan manual,
   * dengan persetujuan yang sudah diberikan saat jadwal dibuat (jalur
   * 'preapproved'). Jadwal HANYA jalan saat aplikasi terbuka — tidak ada
   * daemon latar. Bila pipeline sedang berjalan (manual/terjadwal), run
   * dilewati dan dicatat, bukan diantre.
   */
  async function checkDueSchedules(): Promise<void> {
    if (!mcpUrl || pipelineRunning) return;
    const now = Date.now();
    for (const sched of schedules) {
      if (!isScheduleDue(sched, now)) continue;
      if (pipelineRunning) {
        audit('schedule.skipped', { scheduleId: sched.id, reason: 'scan sedang berjalan' });
        break;
      }
      // Majukan nextRunAt DULU (sebelum run) supaya crash/tutup aplikasi
      // tidak memicu run berulang di tick berikutnya.
      sched.lastRunAt = now;
      sched.nextRunAt = computeNextRun(sched, new Date(now));
      try {
        await saveSchedules(app.getPath('userData'), schedules);
      } catch (err) {
        audit('schedule.run_failed', { scheduleId: sched.id, error: err instanceof Error ? err.message : 'unknown' });
        continue;
      }
      try {
        const result = await runScanPipeline(sched.target, buildScheduleSteps(sched), {
          approval: 'preapproved',
          scheduleId: sched.id,
          scheduleName: sched.name,
        });
        audit('schedule.ran', { scheduleId: sched.id, target: sched.target, findings: result.analysis.findings.length });
      } catch (err) {
        audit('schedule.run_failed', { scheduleId: sched.id, target: sched.target, error: err instanceof Error ? err.message : 'unknown' });
      }
    }
  }
  setInterval(() => {
    void checkDueSchedules();
  }, 60_000);
  setTimeout(() => {
    void checkDueSchedules();
  }, 30_000);

  ipc('bounty:get-schedules', async () => schedules.map((s) => ({ ...s })));
  ipc('bounty:save-schedule', async (_event, input: unknown) => {
    const sched = validateSchedule(input);
    const idx = schedules.findIndex((s) => s.id === sched.id);
    if (idx >= 0) {
      const prev = schedules[idx];
      // Pertahankan createdAt + lastRunAt; nextRunAt dihitung ulang bila
      // target/jam/frekuensi/hari berubah, else pertahankan.
      sched.createdAt = prev.createdAt;
      sched.lastRunAt = prev.lastRunAt;
      sched.nextRunAt =
        prev.target === sched.target && prev.timeOfDay === sched.timeOfDay && prev.cadence === sched.cadence && prev.daysOfWeek.join(',') === sched.daysOfWeek.join(',')
          ? prev.nextRunAt
          : computeNextRun(sched, new Date());
      schedules[idx] = sched;
      audit('schedule.updated', { scheduleId: sched.id, name: sched.name, enabled: sched.enabled });
    } else {
      if (schedules.length >= 20) throw new CodedError('schedule.maxReached');
      schedules.push(sched);
      audit('schedule.created', { scheduleId: sched.id, name: sched.name, target: sched.target });
    }
    await saveSchedules(app.getPath('userData'), schedules);
    return { ok: true, schedules: schedules.map((s) => ({ ...s })) };
  });
  ipc('bounty:delete-schedule', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) throw new CodedError('schedule.invalidId');
    const before = schedules.length;
    schedules = schedules.filter((s) => s.id !== id);
    if (schedules.length === before) throw new CodedError('schedule.notFound');
    await saveSchedules(app.getPath('userData'), schedules);
    audit('schedule.deleted', { scheduleId: id });
    return { ok: true, schedules: schedules.map((s) => ({ ...s })) };
  });
  ipc('bounty:run-schedule-now', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) throw new CodedError('schedule.invalidIdRun');
    const sched = schedules.find((s) => s.id === id);
    if (!sched) throw new CodedError('schedule.notFound');
    const result = await runScanPipeline(sched.target, buildScheduleSteps(sched), {
      approval: 'preapproved',
      scheduleId: sched.id,
      scheduleName: sched.name,
    });
    sched.lastRunAt = Date.now();
    sched.nextRunAt = computeNextRun(sched, new Date());
    await saveSchedules(app.getPath('userData'), schedules);
    audit('schedule.ran', { scheduleId: sched.id, target: sched.target, manual: true, findings: result.analysis.findings.length });
    return result;
  });
}

async function startMcpServer(): Promise<void> {
  const mcp = createMcpServer({ bearerToken: MCP_BEARER_TOKEN, approvalStore });
  const { port, url } = await mcp.start();
  mcpUrl = url;
  stopMcp = mcp.stop;
  audit('app.start', { mcpPort: port });
  try {
    const tools = await listMcpTools(mcpUrl, MCP_BEARER_TOKEN);
    audit('app.start', { mcpToolsVerified: tools });
  } catch (err) {
    audit('error', { event: 'mcp.selfcheck_failed', error: err instanceof Error ? err.message : 'unknown' });
    if (process.env.NODE_ENV !== 'production') console.warn('[mcp] self-check gagal:', err);
  }
}

void app.whenReady().then(() => {
  hardenSession();
  registerIpc();
  setupAutoUpdater();
  // Muat scope program (file rusak → kosong, dicatat di audit).
  void loadScope(app.getPath('userData'))
    .then((s) => {
      scopeFile = s;
    })
    .catch((err: unknown) => {
      audit('error', { event: 'scope.load_failed', error: err instanceof Error ? err.message : 'unknown' });
    });
  // Muat pengaturan (notifikasi dll; file rusak → default, dicatat di audit).
  void loadSettings(app.getPath('userData'))
    .then((s) => {
      appSettings = s;
      currentLang = s.language;
      // Fase 20 — Periksa pembaruan sekali saat aplikasi dibuka (bila diaktifkan).
      if (s.updatesEnabled) {
        void autoUpdater.checkForUpdates().catch(() => {
          // Kegagalan dicatat lewat event 'error' + status 'error'.
        });
      }
    })
    .catch((err: unknown) => {
      audit('error', { event: 'settings.load_failed', error: err instanceof Error ? err.message : 'unknown' });
    });
  // Muat jadwal scan berkala (file rusak → kosong, dicatat di audit).
  void loadSchedules(app.getPath('userData'))
    .then((s) => {
      schedules = s;
    })
    .catch((err: unknown) => {
      audit('error', { event: 'schedule.load_failed', error: err instanceof Error ? err.message : 'unknown' });
    });
  audit('app.start', { version: app.getVersion(), mcpTokenIssued: true });
  void startMcpServer().catch((err: unknown) => {
    audit('error', { event: 'mcp.start_failed', error: err instanceof Error ? err.message : 'unknown' });
    if (process.env.NODE_ENV !== 'production') console.warn('[mcp] gagal start:', err);
  });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  void stopMcp?.();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
