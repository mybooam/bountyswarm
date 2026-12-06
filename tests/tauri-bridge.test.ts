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

import { invoke } from '@tauri-apps/api/core';
import {
  deleteApiKey,
  getApiKeyStatus,
  getBridgeKind,
  getSettings,
  saveApiKey,
  saveSettings,
} from '../src/tauri/bridge';
import type { ApiProvider, AppSettings } from '../electron/preload';

const invokeMock = vi.mocked(invoke);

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
