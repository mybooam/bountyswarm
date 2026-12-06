/**
 * Test bridge Tauri (Fase T3) — `src/tauri/bridge.ts`.
 *
 * Dua jalur diuji: Electron (window.bountyAPI ada → delegasi) dan
 * Tauri (tidak ada → invoke() ke command Rust dengan nama command +
 * nama argumen yang SAMA PERSIS dengan `src-tauri/src/commands/`).
 * Error invoke `{code, message}` diterjemahkan via katalog errors.ts
 * (bahasa 'id' di sini — `document` tidak ada di environment node).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  deleteApiKey,
  deleteHackerOne,
  deleteScan,
  deleteSchedule,
  exportScope,
  executeCommand,
  getAgentStatus,
  getApiKeyStatus,
  getBridgeKind,
  getHackerOneStatus,
  getOllamaStatus,
  getScanHistory,
  getSchedules,
  getScope,
  getSettings,
  onAgentStatus,
  onApprovalRequest,
  onPipelineStage,
  onUpdateStatus,
  requestToolRun,
  resolveApproval,
  runFullScan,
  runScheduleNow,
  saveApiKey,
  saveHackerOne,
  saveSchedule,
  saveScope,
  saveSettings,
  submitReport,
} from '../src/tauri/bridge';
import type { ApiProvider, AppSettings } from '../electron/preload';

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);

const sampleSettings: AppSettings = {
  notificationsEnabled: true,
  theme: 'system',
  focusMode: false,
  updatesEnabled: true,
  panelThemes: {},
  language: 'id',
  accent: { kind: 'preset', preset: 'blue' },
  highContrast: 'auto',
  fontSize: 'medium',
};

function setElectronApi(api: Record<string, unknown>) {
  (globalThis as unknown as Record<string, unknown>).window = { bountyAPI: api };
}

function clearWindow() {
  delete (globalThis as unknown as Record<string, unknown>).window;
}

describe('bridge: jalur Electron (window.bountyAPI ada)', () => {
  const api = {
    getSettings: vi.fn(),
    saveSettings: vi.fn(),
    saveApiKey: vi.fn(),
    deleteApiKey: vi.fn(),
    getApiKeyStatus: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setElectronApi(api);
  });
  afterEach(clearWindow);

  it('getBridgeKind() = electron bila bountyAPI ada', () => {
    expect(getBridgeKind()).toBe('electron');
  });

  it('getSettings didelegasikan ke bountyAPI', async () => {
    api.getSettings.mockResolvedValue(sampleSettings);
    await expect(getSettings()).resolves.toEqual(sampleSettings);
    expect(api.getSettings).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('saveSettings didelegasikan dengan settings yang sama', async () => {
    api.saveSettings.mockResolvedValue({ ok: true, settings: sampleSettings });
    await expect(saveSettings(sampleSettings)).resolves.toEqual({ ok: true, settings: sampleSettings });
    expect(api.saveSettings).toHaveBeenCalledWith(sampleSettings);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('saveApiKey didelegasikan dengan (provider, key)', async () => {
    api.saveApiKey.mockResolvedValue({ ok: true });
    await expect(saveApiKey('gemini' as ApiProvider, 'sk-12345678')).resolves.toEqual({ ok: true });
    expect(api.saveApiKey).toHaveBeenCalledWith('gemini', 'sk-12345678');
  });

  it('deleteApiKey didelegasikan', async () => {
    api.deleteApiKey.mockResolvedValue({ ok: true });
    await expect(deleteApiKey('claude' as ApiProvider)).resolves.toEqual({ ok: true });
    expect(api.deleteApiKey).toHaveBeenCalledWith('claude');
  });

  it('getApiKeyStatus didelegasikan', async () => {
    api.getApiKeyStatus.mockResolvedValue({ configured: ['gemini'], encryptionAvailable: true });
    await expect(getApiKeyStatus()).resolves.toEqual({ configured: ['gemini'], encryptionAvailable: true });
    expect(api.getApiKeyStatus).toHaveBeenCalledTimes(1);
  });
});

describe('bridge: jalur Tauri (tanpa window.bountyAPI)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWindow();
  });
  afterEach(clearWindow);

  it('getBridgeKind() = tauri bila bountyAPI tidak ada', () => {
    expect(getBridgeKind()).toBe('tauri');
  });

  it("getSettings memanggil invoke('get_settings') tanpa argumen", async () => {
    invokeMock.mockResolvedValue(sampleSettings);
    await expect(getSettings()).resolves.toEqual(sampleSettings);
    expect(invokeMock).toHaveBeenCalledWith('get_settings');
  });

  it("saveSettings memanggil invoke('save_settings', { input })", async () => {
    invokeMock.mockResolvedValue({ ok: true, settings: sampleSettings });
    await expect(saveSettings(sampleSettings)).resolves.toEqual({ ok: true, settings: sampleSettings });
    expect(invokeMock).toHaveBeenCalledWith('save_settings', { input: sampleSettings });
  });

  it("saveApiKey memanggil invoke('save_api_key', { provider, api_key })", async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await expect(saveApiKey('gemini' as ApiProvider, 'sk-12345678')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('save_api_key', { provider: 'gemini', api_key: 'sk-12345678' });
  });

  it("deleteApiKey memanggil invoke('delete_api_key', { provider })", async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await expect(deleteApiKey('ollama' as ApiProvider)).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('delete_api_key', { provider: 'ollama' });
  });

  it("getApiKeyStatus memanggil invoke('get_api_key_status') tanpa argumen", async () => {
    invokeMock.mockResolvedValue({ configured: [], encryptionAvailable: false });
    await expect(getApiKeyStatus()).resolves.toEqual({ configured: [], encryptionAvailable: false });
    expect(invokeMock).toHaveBeenCalledWith('get_api_key_status');
  });

  it('error berkode katalog diterjemahkan ke Bahasa Indonesia + .code dipertahankan', async () => {
    invokeMock.mockRejectedValue({ code: 'provider.unknown', message: 'Unknown provider.' });
    const err = await saveApiKey('openai' as ApiProvider, 'sk-12345678').then(
      () => null as unknown as Error & { code?: string },
      (e: unknown) => e as Error & { code?: string },
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('Provider tidak dikenal.');
    expect(err.code).toBe('provider.unknown');
  });

  it('error berkode tak dikenal memakai pesan mentah + .code dipertahankan', async () => {
    invokeMock.mockRejectedValue({
      code: 'keyvault.backendUnavailable',
      message: 'OS keychain backend is not available: boom',
    });
    const err = await saveApiKey('gemini' as ApiProvider, 'sk-12345678').then(
      () => null as unknown as Error & { code?: string },
      (e: unknown) => e as Error & { code?: string },
    );
    expect(err.message).toBe('OS keychain backend is not available: boom');
    expect(err.code).toBe('keyvault.backendUnavailable');
  });
});

// ---------- T7: command pipeline + stores ----------

const samplePlan = {
  command: 'Pindai localhost',
  target: 'localhost',
  steps: [{ id: 's1', title: 'Port scan localhost', tool: 'nmap', target: 'localhost', requiresApproval: true }],
};

const sampleSchedule = {
  id: 'sched-1',
  name: 'Scan malam',
  target: 'http://localhost:8080/cari?q=1',
  tools: ['nmap'],
  cadence: 'daily',
  timeOfDay: '02:30',
  daysOfWeek: [],
  enabled: true,
  createdAt: 1700000000000,
  lastRunAt: null,
  nextRunAt: 1700000000000,
};

describe('bridge T7: jalur Electron — fungsi baru didelegasikan', () => {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    executeCommand: vi.fn(),
    getScope: vi.fn(),
    saveScope: vi.fn(),
    requestToolRun: vi.fn(),
    runFullScan: vi.fn(),
    getScanHistory: vi.fn(),
    deleteScan: vi.fn(),
    getSchedules: vi.fn(),
    saveSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    runScheduleNow: vi.fn(),
    getOllamaStatus: vi.fn(),
    getAgentStatus: vi.fn(),
    resolveApproval: vi.fn(),
    submitReport: vi.fn(),
    saveHackerOne: vi.fn(),
    deleteHackerOne: vi.fn(),
    getHackerOneStatus: vi.fn(),
    onApprovalRequest: vi.fn(),
    onPipelineStage: vi.fn(),
    onAgentStatus: vi.fn(),
    onUpdateStatus: vi.fn(),
    exportScope: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setElectronApi(api);
  });
  afterEach(clearWindow);

  it('executeCommand didelegasikan + note dari main dipakai apa adanya', async () => {
    const res = { ok: true, plan: samplePlan, source: 'llm', note: 'catatan main', scope: [] };
    api.executeCommand.mockResolvedValue(res);
    await expect(executeCommand('Pindai localhost')).resolves.toEqual(res);
    expect(api.executeCommand).toHaveBeenCalledWith('Pindai localhost');
  });

  it('getScope/saveScope didelegasikan', async () => {
    api.getScope.mockResolvedValue({ programs: [] });
    await expect(getScope()).resolves.toEqual({ programs: [] });
    api.saveScope.mockResolvedValue({ ok: true, scope: { programs: [] } });
    await expect(saveScope({ programs: [] })).resolves.toEqual({ ok: true, scope: { programs: [] } });
    expect(api.saveScope).toHaveBeenCalledWith({ programs: [] });
  });

  it('requestToolRun/runFullScan didelegasikan', async () => {
    api.requestToolRun.mockResolvedValue({ status: 'done', stepId: 's1', ok: true });
    await expect(requestToolRun('s1', 'run_nmap', 'localhost')).resolves.toEqual({
      status: 'done',
      stepId: 's1',
      ok: true,
    });
    expect(api.requestToolRun).toHaveBeenCalledWith('s1', 'run_nmap', 'localhost');
    api.runFullScan.mockResolvedValue({ ok: true });
    await expect(runFullScan(samplePlan as never)).resolves.toEqual({ ok: true });
    expect(api.runFullScan).toHaveBeenCalledWith(samplePlan);
  });

  it('jadwal + riwayat didelegasikan', async () => {
    api.getSchedules.mockResolvedValue([sampleSchedule]);
    await expect(getSchedules()).resolves.toEqual([sampleSchedule]);
    api.saveSchedule.mockResolvedValue({ ok: true, schedules: [sampleSchedule] });
    await expect(saveSchedule(sampleSchedule as never)).resolves.toEqual({
      ok: true,
      schedules: [sampleSchedule],
    });
    api.deleteSchedule.mockResolvedValue({ ok: true, schedules: [] });
    await expect(deleteSchedule('sched-1')).resolves.toEqual({ ok: true, schedules: [] });
    api.runScheduleNow.mockResolvedValue({ ok: true });
    await expect(runScheduleNow('sched-1')).resolves.toEqual({ ok: true });
    api.getScanHistory.mockResolvedValue([]);
    await expect(getScanHistory()).resolves.toEqual([]);
    api.deleteScan.mockResolvedValue({ ok: true, history: [] });
    await expect(deleteScan('x')).resolves.toEqual({ ok: true, history: [] });
  });

  it('getOllamaStatus/getAgentStatus/resolveApproval/submitReport didelegasikan', async () => {
    api.getOllamaStatus.mockResolvedValue({ available: false, models: [], model: 'llama3.1:8b' });
    await expect(getOllamaStatus()).resolves.toEqual({ available: false, models: [], model: 'llama3.1:8b' });
    api.getAgentStatus.mockResolvedValue({ planner: 'idle' });
    await expect(getAgentStatus()).resolves.toEqual({ planner: 'idle' });
    api.resolveApproval.mockResolvedValue({ ok: true });
    await expect(resolveApproval('r1', true)).resolves.toEqual({ ok: true });
    expect(api.resolveApproval).toHaveBeenCalledWith('r1', true);
    api.submitReport.mockResolvedValue({ ok: true, simulated: true });
    await expect(submitReport('# draf laporan yang cukup panjang untuk lolos validasi')).resolves.toEqual({
      ok: true,
      simulated: true,
    });
  });

  it('HackerOne didelegasikan', async () => {
    api.saveHackerOne.mockResolvedValue({ ok: true });
    await expect(saveHackerOne('alice', 'tok-12345678')).resolves.toEqual({ ok: true });
    expect(api.saveHackerOne).toHaveBeenCalledWith('alice', 'tok-12345678');
    api.deleteHackerOne.mockResolvedValue({ ok: true });
    await expect(deleteHackerOne()).resolves.toEqual({ ok: true });
    api.getHackerOneStatus.mockResolvedValue({ configured: true, username: 'alice' });
    await expect(getHackerOneStatus()).resolves.toEqual({ configured: true, username: 'alice' });
  });

  it('langganan event didelegasikan (onApprovalRequest/onPipelineStage/onAgentStatus/onUpdateStatus)', () => {
    const unsub = () => undefined;
    api.onApprovalRequest.mockReturnValue(unsub);
    api.onPipelineStage.mockReturnValue(unsub);
    api.onAgentStatus.mockReturnValue(unsub);
    api.onUpdateStatus.mockReturnValue(unsub);
    const cb = () => undefined;
    expect(onApprovalRequest(cb as never)).toBe(unsub);
    expect(onPipelineStage(cb as never)).toBe(unsub);
    expect(onAgentStatus(cb as never)).toBe(unsub);
    expect(onUpdateStatus(cb as never)).toBe(unsub);
    expect(listenMock).not.toHaveBeenCalled();
  });

  it('operasi tunda tetap didelegasikan di mode Electron (bukan throw)', async () => {
    api.exportScope.mockResolvedValue({ ok: true, path: '/tmp/scope.json' });
    await expect(exportScope()).resolves.toEqual({ ok: true, path: '/tmp/scope.json' });
  });
});

describe('bridge T7: jalur Tauri — kontrak invoke command pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWindow();
  });
  afterEach(clearWindow);

  it("executeCommand invoke('execute_command', { command }) + note LLM diterjemahkan bridge", async () => {
    invokeMock.mockResolvedValue({ ok: true, plan: samplePlan, source: 'llm', scope: [] });
    const res = await executeCommand('Pindai localhost');
    expect(invokeMock).toHaveBeenCalledWith('execute_command', { command: 'Pindai localhost' });
    expect(res.note).toBe('Rencana dibuat oleh Planner via LLM (prioritas: Gemini free → Ollama lokal).');
    expect(res.scope).toEqual([]);
  });

  it('executeCommand fallback: note memakai fallbackReason', async () => {
    invokeMock.mockResolvedValue({
      ok: true,
      plan: samplePlan,
      source: 'template-fallback',
      scope: [],
      fallbackReason: 'semua provider gagal',
    });
    const res = await executeCommand('Pindai localhost');
    expect(res.note).toContain('semua provider gagal');
    expect(res.note).toContain('template lokal');
  });

  it("requestToolRun invoke('request_tool_run', { step_id, tool, target })", async () => {
    invokeMock.mockResolvedValue({ status: 'done', stepId: 's1', ok: true });
    await expect(requestToolRun('s1', 'run_nmap', 'localhost')).resolves.toEqual({
      status: 'done',
      stepId: 's1',
      ok: true,
    });
    expect(invokeMock).toHaveBeenCalledWith('request_tool_run', {
      step_id: 's1',
      tool: 'run_nmap',
      target: 'localhost',
    });
  });

  it("runFullScan invoke('run_full_scan', { plan })", async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await expect(runFullScan(samplePlan as never)).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('run_full_scan', { plan: samplePlan });
  });

  it("getScope/saveScope invoke('get_scope'/'save_scope', { scope })", async () => {
    invokeMock.mockResolvedValue({ programs: [] });
    await expect(getScope()).resolves.toEqual({ programs: [] });
    expect(invokeMock).toHaveBeenCalledWith('get_scope');
    invokeMock.mockResolvedValue({ ok: true, scope: { programs: [] } });
    await expect(saveScope({ programs: [] })).resolves.toEqual({ ok: true, scope: { programs: [] } });
    expect(invokeMock).toHaveBeenCalledWith('save_scope', { scope: { programs: [] } });
  });

  it("jadwal invoke('get_schedules'/'save_schedule' { input }/'delete_schedule' { id }/'run_schedule_now' { id })", async () => {
    invokeMock.mockResolvedValue([sampleSchedule]);
    await expect(getSchedules()).resolves.toEqual([sampleSchedule]);
    expect(invokeMock).toHaveBeenCalledWith('get_schedules');
    invokeMock.mockResolvedValue({ ok: true, schedules: [sampleSchedule] });
    await expect(saveSchedule(sampleSchedule as never)).resolves.toEqual({
      ok: true,
      schedules: [sampleSchedule],
    });
    expect(invokeMock).toHaveBeenCalledWith('save_schedule', { input: sampleSchedule });
    invokeMock.mockResolvedValue({ ok: true, schedules: [] });
    await expect(deleteSchedule('sched-1')).resolves.toEqual({ ok: true, schedules: [] });
    expect(invokeMock).toHaveBeenCalledWith('delete_schedule', { id: 'sched-1' });
    invokeMock.mockResolvedValue({ ok: true });
    await expect(runScheduleNow('sched-1')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('run_schedule_now', { id: 'sched-1' });
  });

  it("riwayat invoke('get_scan_history'/'delete_scan', { id })", async () => {
    invokeMock.mockResolvedValue([]);
    await expect(getScanHistory()).resolves.toEqual([]);
    expect(invokeMock).toHaveBeenCalledWith('get_scan_history');
    invokeMock.mockResolvedValue({ ok: true, history: [] });
    await expect(deleteScan('x')).resolves.toEqual({ ok: true, history: [] });
    expect(invokeMock).toHaveBeenCalledWith('delete_scan', { id: 'x' });
  });

  it("getOllamaStatus/getAgentStatus/resolveApproval/submitReport invoke dengan nama yang benar", async () => {
    invokeMock.mockResolvedValue({ available: true, models: ['llama3.1:8b'], model: 'llama3.1:8b' });
    await expect(getOllamaStatus()).resolves.toEqual({
      available: true,
      models: ['llama3.1:8b'],
      model: 'llama3.1:8b',
    });
    expect(invokeMock).toHaveBeenCalledWith('get_ollama_status');
    invokeMock.mockResolvedValue({ planner: 'idle', executor: 'idle', analyst: 'idle', reporter: 'idle' });
    await expect(getAgentStatus()).resolves.toEqual({
      planner: 'idle',
      executor: 'idle',
      analyst: 'idle',
      reporter: 'idle',
    });
    expect(invokeMock).toHaveBeenCalledWith('get_agent_status');
    invokeMock.mockResolvedValue({ ok: true });
    await expect(resolveApproval('r1', false)).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('resolve_approval', { request_id: 'r1', approved: false });
    invokeMock.mockResolvedValue({ ok: true, simulated: true });
    await expect(submitReport('# draf')).resolves.toEqual({ ok: true, simulated: true });
    expect(invokeMock).toHaveBeenCalledWith('submit_report', { markdown: '# draf' });
  });

  it('saveHackerOne disusun dari saveApiKey dengan JSON {"username","token"}', async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await expect(saveHackerOne(' alice ', ' tok-12345678 ')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('save_api_key', {
      provider: 'hackerone',
      api_key: JSON.stringify({ username: 'alice', token: 'tok-12345678' }),
    });
    invokeMock.mockResolvedValue({ ok: true });
    await expect(deleteHackerOne()).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('delete_api_key', { provider: 'hackerone' });
  });

  it('getHackerOneStatus di Tauri: configured dari key status, username null', async () => {
    invokeMock.mockResolvedValue({ configured: ['hackerone'], encryptionAvailable: true });
    await expect(getHackerOneStatus()).resolves.toEqual({ configured: true, username: null });
    expect(invokeMock).toHaveBeenCalledWith('get_api_key_status');
    invokeMock.mockResolvedValue({ configured: [], encryptionAvailable: false });
    await expect(getHackerOneStatus()).resolves.toEqual({ configured: false, username: null });
  });

  it('operasi yang dulu ditunda (T7) kini invoke nyata di mode Tauri (T8)', async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/scope.json' });
    await expect(exportScope()).resolves.toEqual({ ok: true, path: '/tmp/scope.json' });
    expect(invokeMock).toHaveBeenCalledWith('export_scope');
  });

  it('langganan event Tauri memakai listen() dengan nama event yang benar', () => {
    const unlisten = vi.fn();
    listenMock.mockResolvedValue(unlisten);
    const cb = vi.fn();
    const offApproval = onApprovalRequest(cb);
    expect(listenMock).toHaveBeenCalledWith('bounty:approval-request', expect.any(Function));
    const offStage = onPipelineStage(cb);
    expect(listenMock).toHaveBeenCalledWith('bounty:pipeline-stage', expect.any(Function));
    const offStatus = onAgentStatus(cb);
    expect(listenMock).toHaveBeenCalledWith('bounty:agent-status', expect.any(Function));
    expect(typeof offApproval).toBe('function');
    expect(typeof offStage).toBe('function');
    expect(typeof offStatus).toBe('function');
  });

  it('onUpdateStatus di Tauri memakai listen() (T8 — dulu unsubscribe no-op)', () => {
    const unlisten = vi.fn();
    listenMock.mockResolvedValue(unlisten);
    const off = onUpdateStatus(() => undefined);
    expect(listenMock).toHaveBeenCalledWith('bounty:update-status', expect.any(Function));
    expect(typeof off).toBe('function');
  });
});

// ---------- T8: dialog file + HackerOne + update + notifikasi ----------

import {
  checkForUpdates,
  downloadUpdate,
  exportAuditLog,
  exportBackup,
  exportHistoryCsv,
  exportReport,
  exportTheme,
  getAuditLogInfo,
  getHackerOneReports,
  getNucleiTemplatesStatus,
  getUpdateState,
  importBackup,
  importHackerOneReports,
  importScope,
  importTheme,
  installUpdate,
  openHackerOneReport,
  pickAttachments,
  submitReportHackerOne,
  updateNucleiTemplates,
} from '../src/tauri/bridge';

describe('bridge T8: jalur Electron — fungsi baru didelegasikan', () => {
  const api: Record<string, ReturnType<typeof vi.fn>> = {
    exportScope: vi.fn(),
    importScope: vi.fn(),
    getNucleiTemplatesStatus: vi.fn(),
    updateNucleiTemplates: vi.fn(),
    submitReportHackerOne: vi.fn(),
    pickAttachments: vi.fn(),
    exportHistoryCsv: vi.fn(),
    exportBackup: vi.fn(),
    importBackup: vi.fn(),
    exportTheme: vi.fn(),
    importTheme: vi.fn(),
    exportReport: vi.fn(),
    getUpdateState: vi.fn(),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    installUpdate: vi.fn(),
    onUpdateStatus: vi.fn(),
    getAuditLogInfo: vi.fn(),
    exportAuditLog: vi.fn(),
    getHackerOneReports: vi.fn(),
    importHackerOneReports: vi.fn(),
    openHackerOneReport: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setElectronApi(api);
  });
  afterEach(clearWindow);

  it('dialog file + tema + backup didelegasikan', async () => {
    api.exportScope.mockResolvedValue({ ok: true, path: '/tmp/scope.json' });
    await expect(exportScope()).resolves.toEqual({ ok: true, path: '/tmp/scope.json' });
    api.importScope.mockResolvedValue({ ok: true, scope: { programs: [] } });
    await expect(importScope()).resolves.toEqual({ ok: true, scope: { programs: [] } });
    api.exportHistoryCsv.mockResolvedValue({ ok: true, path: '/tmp/r.csv', scans: 2 });
    await expect(exportHistoryCsv(['a'])).resolves.toEqual({ ok: true, path: '/tmp/r.csv', scans: 2 });
    expect(api.exportHistoryCsv).toHaveBeenCalledWith(['a']);
    api.exportBackup.mockResolvedValue({ ok: true, path: '/tmp/b.json', counts: { scans: 1 }, warnings: [] });
    await expect(exportBackup()).resolves.toEqual({ ok: true, path: '/tmp/b.json', counts: { scans: 1 }, warnings: [] });
    api.importBackup.mockResolvedValue({ ok: true, restored: { scans: 1 } });
    await expect(importBackup()).resolves.toEqual({ ok: true, restored: { scans: 1 } });
    api.exportTheme.mockResolvedValue({ ok: true, path: '/tmp/t.json' });
    await expect(exportTheme()).resolves.toEqual({ ok: true, path: '/tmp/t.json' });
    api.importTheme.mockResolvedValue({ ok: true, settings: sampleSettings });
    await expect(importTheme()).resolves.toEqual({ ok: true, settings: sampleSettings });
    api.exportReport.mockResolvedValue({ ok: true, path: '/tmp/r.pdf' });
    await expect(exportReport({ markdown: '# x', title: 'T', format: 'pdf' })).resolves.toEqual({
      ok: true,
      path: '/tmp/r.pdf',
    });
    expect(api.exportReport).toHaveBeenCalledWith({ markdown: '# x', title: 'T', format: 'pdf' });
    api.pickAttachments.mockResolvedValue({ ok: true, files: [], skipped: [] });
    await expect(pickAttachments()).resolves.toEqual({ ok: true, files: [], skipped: [] });
  });

  it('template Nuclei + audit log didelegasikan', async () => {
    const status = { bundledCount: 1, officialCount: 2, nucleiAvailable: true };
    api.getNucleiTemplatesStatus.mockResolvedValue(status);
    await expect(getNucleiTemplatesStatus()).resolves.toEqual(status);
    api.updateNucleiTemplates.mockResolvedValue({ ok: true, status, output: 'ok' });
    await expect(updateNucleiTemplates()).resolves.toEqual({ ok: true, status, output: 'ok' });
    api.getAuditLogInfo.mockResolvedValue({ lines: 3, firstTs: 't1', lastTs: 't3', skipped: 0 });
    await expect(getAuditLogInfo()).resolves.toEqual({ lines: 3, firstTs: 't1', lastTs: 't3', skipped: 0 });
    api.exportAuditLog.mockResolvedValue({ ok: true, path: '/tmp/a.jsonl', lines: 3, skipped: 0 });
    await expect(exportAuditLog('jsonl')).resolves.toEqual({ ok: true, path: '/tmp/a.jsonl', lines: 3, skipped: 0 });
    expect(api.exportAuditLog).toHaveBeenCalledWith('jsonl');
  });

  it('HackerOne + update didelegasikan', async () => {
    api.submitReportHackerOne.mockResolvedValue({ ok: true, reportId: '1', url: 'https://hackerone.com/reports/1' });
    await expect(submitReportHackerOne('acme', 'XSS', '# draf', 'high', ['/tmp/a.png'])).resolves.toEqual({
      ok: true,
      reportId: '1',
      url: 'https://hackerone.com/reports/1',
    });
    expect(api.submitReportHackerOne).toHaveBeenCalledWith('acme', 'XSS', '# draf', 'high', ['/tmp/a.png']);
    api.getHackerOneReports.mockResolvedValue({ importedAt: 1, reports: [] });
    await expect(getHackerOneReports()).resolves.toEqual({ importedAt: 1, reports: [] });
    api.importHackerOneReports.mockResolvedValue({ ok: true, importedAt: 2, reports: [] });
    await expect(importHackerOneReports()).resolves.toEqual({ ok: true, importedAt: 2, reports: [] });
    api.openHackerOneReport.mockResolvedValue({ ok: true });
    await expect(openHackerOneReport('https://hackerone.com/reports/1')).resolves.toEqual({ ok: true });
    expect(api.openHackerOneReport).toHaveBeenCalledWith('https://hackerone.com/reports/1');
    const upd = { status: 'idle', currentVersion: '0.1.0', lastCheckedAt: null };
    api.getUpdateState.mockResolvedValue(upd);
    await expect(getUpdateState()).resolves.toEqual(upd);
    api.checkForUpdates.mockResolvedValue({ ...upd, status: 'available', availableVersion: '0.2.0' });
    await expect(checkForUpdates()).resolves.toEqual({ ...upd, status: 'available', availableVersion: '0.2.0' });
    api.downloadUpdate.mockResolvedValue({ ...upd, status: 'downloaded' });
    await expect(downloadUpdate()).resolves.toEqual({ ...upd, status: 'downloaded' });
    api.installUpdate.mockResolvedValue({ ok: true });
    await expect(installUpdate()).resolves.toEqual({ ok: true });
    const unsub = () => undefined;
    api.onUpdateStatus.mockReturnValue(unsub);
    expect(onUpdateStatus(() => undefined)).toBe(unsub);
    expect(listenMock).not.toHaveBeenCalled();
  });
});

describe('bridge T8: jalur Tauri — kontrak invoke 21 command baru', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWindow();
  });
  afterEach(clearWindow);

  it("exportScope/importScope invoke('export_scope'/'import_scope') tanpa argumen", async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/s.json' });
    await expect(exportScope()).resolves.toEqual({ ok: true, path: '/tmp/s.json' });
    expect(invokeMock).toHaveBeenCalledWith('export_scope');
    invokeMock.mockResolvedValue({ ok: false, cancelled: true });
    await expect(importScope()).resolves.toEqual({ ok: false, cancelled: true });
    expect(invokeMock).toHaveBeenCalledWith('import_scope');
  });

  it("getNucleiTemplatesStatus/updateNucleiTemplates invoke dengan nama yang benar", async () => {
    invokeMock.mockResolvedValue({ bundledCount: 1 });
    await expect(getNucleiTemplatesStatus()).resolves.toEqual({ bundledCount: 1 });
    expect(invokeMock).toHaveBeenCalledWith('get_nuclei_templates_status');
    invokeMock.mockResolvedValue({ ok: true, status: {}, output: 'ok' });
    await expect(updateNucleiTemplates()).resolves.toEqual({ ok: true, status: {}, output: 'ok' });
    expect(invokeMock).toHaveBeenCalledWith('update_nuclei_templates');
  });

  it("submitReportHackerOne invoke('submit_report_hackerone', snake_case)", async () => {
    invokeMock.mockResolvedValue({ ok: true, simulated: false, reportId: '7', url: 'u', attachmentIds: [], failedAttachments: [], attachmentsSkipped: false });
    await expect(submitReportHackerOne('acme', 'XSS', '# draf', 'high', ['/tmp/a.png'])).resolves.toEqual({
      ok: true, simulated: false, reportId: '7', url: 'u', attachmentIds: [], failedAttachments: [], attachmentsSkipped: false,
    });
    expect(invokeMock).toHaveBeenCalledWith('submit_report_hackerone', {
      team_handle: 'acme',
      title: 'XSS',
      markdown: '# draf',
      severity_rating: 'high',
      attachment_paths: ['/tmp/a.png'],
    });
  });

  it("pickAttachments invoke('pick_attachments') tanpa argumen", async () => {
    invokeMock.mockResolvedValue({ ok: true, files: [], skipped: [] });
    await expect(pickAttachments()).resolves.toEqual({ ok: true, files: [], skipped: [] });
    expect(invokeMock).toHaveBeenCalledWith('pick_attachments');
  });

  it("exportHistoryCsv invoke('export_history_csv', { scan_ids })", async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/r.csv', scans: 2 });
    await expect(exportHistoryCsv(['a', 'b'])).resolves.toEqual({ ok: true, path: '/tmp/r.csv', scans: 2 });
    expect(invokeMock).toHaveBeenCalledWith('export_history_csv', { scan_ids: ['a', 'b'] });
  });

  it("exportBackup/importBackup invoke; kode error impor diterjemahkan ke Bahasa Indonesia", async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/b.json', counts: { scans: 1, schedules: 0, programs: 0, auditLines: 0 }, warnings: [] });
    await expect(exportBackup()).resolves.toEqual({
      ok: true, path: '/tmp/b.json', counts: { scans: 1, schedules: 0, programs: 0, auditLines: 0 }, warnings: [],
    });
    expect(invokeMock).toHaveBeenCalledWith('export_backup');
    invokeMock.mockResolvedValue({ ok: false, errors: ['backup.wrongApp', 'backup.unsupportedVersion'] });
    const res = await importBackup();
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual([
      'File ini bukan cadangan BountySwarm (app tidak cocok).',
      'Versi cadangan tidak didukung: {version} (didukung: {supported}).',
    ]);
    expect(invokeMock).toHaveBeenCalledWith('import_backup');
  });

  it("exportTheme/importTheme invoke; kode error impor diterjemahkan", async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/t.json' });
    await expect(exportTheme()).resolves.toEqual({ ok: true, path: '/tmp/t.json' });
    expect(invokeMock).toHaveBeenCalledWith('export_theme');
    invokeMock.mockResolvedValue({ ok: false, errors: ['theme.invalidJson'] });
    const res = await importTheme();
    expect(res.ok).toBe(false);
    expect(res.errors).toEqual(['File tema bukan JSON yang valid.']);
    expect(invokeMock).toHaveBeenCalledWith('import_theme');
  });

  it("exportReport invoke('export_report', { payload })", async () => {
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/r.md' });
    await expect(exportReport({ markdown: '# x', title: 'T', format: 'md' })).resolves.toEqual({
      ok: true,
      path: '/tmp/r.md',
    });
    expect(invokeMock).toHaveBeenCalledWith('export_report', {
      payload: { markdown: '# x', title: 'T', format: 'md' },
    });
  });

  it("update invoke('get_update_state'/'check_for_updates'/'download_update'/'install_update')", async () => {
    const upd = { status: 'idle', currentVersion: '0.1.0', lastCheckedAt: null };
    invokeMock.mockResolvedValue(upd);
    await expect(getUpdateState()).resolves.toEqual(upd);
    expect(invokeMock).toHaveBeenCalledWith('get_update_state');
    invokeMock.mockResolvedValue({ ...upd, status: 'checking' });
    await expect(checkForUpdates()).resolves.toEqual({ ...upd, status: 'checking' });
    expect(invokeMock).toHaveBeenCalledWith('check_for_updates');
    invokeMock.mockResolvedValue({ ...upd, status: 'downloading', percent: 50 });
    await expect(downloadUpdate()).resolves.toEqual({ ...upd, status: 'downloading', percent: 50 });
    expect(invokeMock).toHaveBeenCalledWith('download_update');
    invokeMock.mockResolvedValue({ ok: true });
    await expect(installUpdate()).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('install_update');
  });

  it("onUpdateStatus di Tauri memakai listen('bounty:update-status')", () => {
    const unlisten = vi.fn();
    listenMock.mockResolvedValue(unlisten);
    const cb = vi.fn();
    const off = onUpdateStatus(cb);
    expect(listenMock).toHaveBeenCalledWith('bounty:update-status', expect.any(Function));
    expect(typeof off).toBe('function');
  });

  it("getAuditLogInfo/exportAuditLog invoke dengan nama + argumen yang benar", async () => {
    invokeMock.mockResolvedValue({ lines: 5, firstTs: 't1', lastTs: 't5', skipped: 1 });
    await expect(getAuditLogInfo()).resolves.toEqual({ lines: 5, firstTs: 't1', lastTs: 't5', skipped: 1 });
    expect(invokeMock).toHaveBeenCalledWith('get_audit_log_info');
    invokeMock.mockResolvedValue({ ok: true, path: '/tmp/a.csv', lines: 5, skipped: 1 });
    await expect(exportAuditLog('csv')).resolves.toEqual({ ok: true, path: '/tmp/a.csv', lines: 5, skipped: 1 });
    expect(invokeMock).toHaveBeenCalledWith('export_audit_log', { format: 'csv' });
  });

  it("getHackerOneReports/importHackerOneReports/openHackerOneReport invoke dengan nama yang benar", async () => {
    invokeMock.mockResolvedValue({ importedAt: null, reports: [] });
    await expect(getHackerOneReports()).resolves.toEqual({ importedAt: null, reports: [] });
    expect(invokeMock).toHaveBeenCalledWith('get_hackerone_reports');
    invokeMock.mockResolvedValue({ ok: true, importedAt: 9, reports: [{ id: '1' }] });
    await expect(importHackerOneReports()).resolves.toEqual({ ok: true, importedAt: 9, reports: [{ id: '1' }] });
    expect(invokeMock).toHaveBeenCalledWith('import_hackerone_reports');
    invokeMock.mockResolvedValue({ ok: true });
    await expect(openHackerOneReport('https://hackerone.com/reports/123')).resolves.toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('open_hackerone_report', { url: 'https://hackerone.com/reports/123' });
  });

  it('tidak ada lagi operasi yang melempar tauri.notAvailable di mode Tauri', async () => {
    invokeMock.mockResolvedValue({ ok: true });
    await expect(exportScope()).resolves.toEqual({ ok: true });
    invokeMock.mockResolvedValue({ status: 'idle', currentVersion: '0.1.0', lastCheckedAt: null });
    await expect(getUpdateState()).resolves.toEqual({ status: 'idle', currentVersion: '0.1.0', lastCheckedAt: null });
    expect(invokeMock).toHaveBeenCalled();
  });
});
