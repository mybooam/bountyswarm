/**
 * Pengaturan aplikasi — MAIN ONLY (fs saja, tanpa import Electron
 * supaya bisa diuji unit). File: <userData>/settings.json, mode 0600.
 */
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { validatePanelThemes, type PanelTheme } from '../src/ui/panelThemes';
import { validateAccent, type AccentChoice } from '../src/ui/accentColors';
import { validateFontSize, type FontSizeChoice } from '../src/ui/fontSize';
import { validateHighContrast, type HighContrastChoice } from '../src/ui/highContrast';
import { CodedError } from '../src/i18n/errors';
import { isLanguage, type Language } from '../src/i18n/strings';

export type ThemeChoice = 'system' | 'dark' | 'light';

export interface AppSettings {
  /** Tampilkan notifikasi OS saat full-scan selesai. Default: true. */
  notificationsEnabled: boolean;
  /** Tema tampilan. Default: 'system' (ikut OS). */
  theme: ThemeChoice;
  /** Mode fokus: sembunyikan panel sekunder (Riwayat, Statistik, Ringkasan, Jadwal, Pengaturan). Default: false. */
  focusMode: boolean;
  /** Periksa pembaruan dari GitHub Releases saat aplikasi dibuka. Default: true. */
  updatesEnabled: boolean;
  /** Tema per-panel (Fase 23): panel → 'inherit' | 'dark' | 'light'. Default: {} (semua ikut tema global). */
  panelThemes: Record<string, PanelTheme>;
  /** Bahasa UI (Fase 24): 'id' | 'en'. Default: 'id'. */
  language: Language;
  /** Warna aksen (Fase 26): preset atau hex kustom. Default: preset biru. */
  accent: AccentChoice;
  /** Mode kontras tinggi (Fase 28, tri-state Fase 30): 'auto' = ikut prefers-contrast OS. Default: 'auto'. */
  highContrast: HighContrastChoice;
  /** Ukuran font aplikasi (Fase 29): 'small' | 'medium' | 'large' | 'xlarge'. Default: 'medium' (16px). */
  fontSize: FontSizeChoice;
}

export const DEFAULT_SETTINGS: AppSettings = { notificationsEnabled: true, theme: 'system', focusMode: false, updatesEnabled: true, panelThemes: {}, language: 'id', accent: { kind: 'preset', preset: 'blue' }, highContrast: 'auto', fontSize: 'medium' };

const THEMES: ThemeChoice[] = ['system', 'dark', 'light'];

export const SETTINGS_FILENAME = 'settings.json';

export function settingsPath(userDataPath: string): string {
  return join(userDataPath, SETTINGS_FILENAME);
}

export async function loadSettings(userDataPath: string): Promise<AppSettings> {
  let raw: string;
  try {
    raw = await readFile(settingsPath(userDataPath), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    throw new CodedError('settings.unreadable', { detail: (err as Error).message });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new CodedError('settings.invalidJson');
  }
  const obj = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  return {
    notificationsEnabled: typeof obj.notificationsEnabled === 'boolean' ? obj.notificationsEnabled : DEFAULT_SETTINGS.notificationsEnabled,
    theme: typeof obj.theme === 'string' && (THEMES as string[]).includes(obj.theme) ? (obj.theme as ThemeChoice) : DEFAULT_SETTINGS.theme,
    focusMode: typeof obj.focusMode === 'boolean' ? obj.focusMode : DEFAULT_SETTINGS.focusMode,
    updatesEnabled: typeof obj.updatesEnabled === 'boolean' ? obj.updatesEnabled : DEFAULT_SETTINGS.updatesEnabled,
    panelThemes: validatePanelThemes(obj.panelThemes),
    language: isLanguage(obj.language) ? obj.language : DEFAULT_SETTINGS.language,
    accent: validateAccent(obj.accent),
    highContrast: validateHighContrast(obj.highContrast),
    fontSize: validateFontSize(obj.fontSize),
  };
}

export async function saveSettings(userDataPath: string, input: unknown): Promise<AppSettings> {
  const obj = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const settings: AppSettings = {
    notificationsEnabled:
      typeof obj.notificationsEnabled === 'boolean' ? obj.notificationsEnabled : DEFAULT_SETTINGS.notificationsEnabled,
    theme: typeof obj.theme === 'string' && (THEMES as string[]).includes(obj.theme) ? (obj.theme as ThemeChoice) : DEFAULT_SETTINGS.theme,
    focusMode: typeof obj.focusMode === 'boolean' ? obj.focusMode : DEFAULT_SETTINGS.focusMode,
    updatesEnabled: typeof obj.updatesEnabled === 'boolean' ? obj.updatesEnabled : DEFAULT_SETTINGS.updatesEnabled,
    panelThemes: validatePanelThemes(obj.panelThemes),
    language: isLanguage(obj.language) ? obj.language : DEFAULT_SETTINGS.language,
    accent: validateAccent(obj.accent),
    highContrast: validateHighContrast(obj.highContrast),
    fontSize: validateFontSize(obj.fontSize),
  };
  await mkdir(userDataPath, { recursive: true });
  const path = settingsPath(userDataPath);
  await writeFile(path, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
  return settings;
}
