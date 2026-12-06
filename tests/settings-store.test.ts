import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../electron/settingsStore';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-settings-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('settingsStore', () => {
  it('tanpa file → default (notifikasi aktif, tema sistem, update aktif, panel ikut tema)', async () => {
    expect(await loadSettings(dir)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.notificationsEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect(DEFAULT_SETTINGS.focusMode).toBe(false);
    expect(DEFAULT_SETTINGS.updatesEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.panelThemes).toEqual({});
    expect(DEFAULT_SETTINGS.accent).toEqual({ kind: 'preset', preset: 'blue' });
    expect(DEFAULT_SETTINGS.highContrast).toBe('auto');
    expect(DEFAULT_SETTINGS.fontSize).toBe('medium');
  });

  it('save → load kembali sama (termasuk focusMode + updatesEnabled + panelThemes + language + accent + highContrast + fontSize)', async () => {
    const saved = await saveSettings(dir, { notificationsEnabled: false, theme: 'dark', focusMode: true, updatesEnabled: false, panelThemes: { history: 'dark', settings: 'light' }, language: 'en', accent: { kind: 'custom', hex: '#FF8800' }, highContrast: 'on', fontSize: 'large' });
    expect(saved.notificationsEnabled).toBe(false);
    expect(saved.theme).toBe('dark');
    expect(saved.focusMode).toBe(true);
    expect(saved.updatesEnabled).toBe(false);
    expect(saved.panelThemes).toEqual({ history: 'dark', settings: 'light' });
    expect(saved.language).toBe('en');
    expect(saved.accent).toEqual({ kind: 'custom', hex: '#ff8800' });
    expect(saved.highContrast).toBe('on');
    expect(saved.fontSize).toBe('large');
    expect(await loadSettings(dir)).toEqual({ notificationsEnabled: false, theme: 'dark', focusMode: true, updatesEnabled: false, panelThemes: { history: 'dark', settings: 'light' }, language: 'en', accent: { kind: 'custom', hex: '#ff8800' }, highContrast: 'on', fontSize: 'large' });
  });

  it('fontSize: tak dikenal / bukan string → default medium', async () => {
    expect((await saveSettings(dir, { fontSize: 'huge' })).fontSize).toBe('medium');
    expect((await saveSettings(dir, { fontSize: 18 })).fontSize).toBe('medium');
    expect((await saveSettings(dir, { fontSize: 'xlarge' })).fontSize).toBe('xlarge');
  });

  it('highContrast: boolean lama dimigrasikan (true → on, false → auto); nilai lain → auto', async () => {
    expect((await saveSettings(dir, { highContrast: true })).highContrast).toBe('on');
    expect((await saveSettings(dir, { highContrast: false })).highContrast).toBe('auto');
    expect((await saveSettings(dir, { highContrast: 'ya' })).highContrast).toBe('auto');
    expect((await saveSettings(dir, { highContrast: 'off' })).highContrast).toBe('off');
  });

  it('accent: preset tak dikenal / hex tak valid → default biru', async () => {
    expect((await saveSettings(dir, { accent: { kind: 'preset', preset: 'pink' } })).accent).toEqual({ kind: 'preset', preset: 'blue' });
    expect((await saveSettings(dir, { accent: { kind: 'custom', hex: 'bukan-hex' } })).accent).toEqual({ kind: 'preset', preset: 'blue' });
  });

  it('language: nilai tak dikenal → default id', async () => {
    const saved = await saveSettings(dir, { language: 'fr' });
    expect(saved.language).toBe('id');
    expect(DEFAULT_SETTINGS.language).toBe('id');
  });

  it('panelThemes: panel tak dikenal / nilai tak valid dibuang', async () => {
    const saved = await saveSettings(dir, { panelThemes: { history: 'dark', bukanPanel: 'dark', stats: 'ungu' } });
    expect(saved.panelThemes).toEqual({ history: 'dark' });
  });

  it('field tidak dikenal / bukan boolean → default', async () => {
    const saved = await saveSettings(dir, { notificationsEnabled: 'ya', theme: 'ungu', lain: 1 });
    expect(saved).toEqual(DEFAULT_SETTINGS);
  });

  it('file rusak → error jelas', async () => {
    writeFileSync(join(dir, 'settings.json'), '{rusak');
    await expect(loadSettings(dir)).rejects.toThrow(/rusak/);
  });
});
