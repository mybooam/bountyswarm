/**
 * File tema (Fase 27) — modul murni.
 *
 * Satu file JSON untuk berbagi kombinasi tampilan antar mesin:
 * tema global + aksen + tema per-panel. Bahasa SENGAJA tidak ikut
 * (bukan visual). File tidak pernah berisi API key, scope, riwayat,
 * atau jadwal — hanya tampilan.
 *
 * Impor bersifat atomic seperti restore backup (Fase 18): seluruh
 * isi divalidasi dulu; bila ada yang tidak valid, tidak ada yang
 * ditulis. Field yang hilang mendapat default agar file lama tetap
 * bisa dibaca; nilai yang ADA tapi tidak valid menolak file.
 */
import { ACCENT_PRESETS, DEFAULT_ACCENT, isValidHex, validateAccent, type AccentChoice } from '../ui/accentColors';
import { validatePanelThemes, type PanelTheme } from '../ui/panelThemes';
import { FONT_SIZE_CHOICES, validateFontSize, type FontSizeChoice } from '../ui/fontSize';
import { HIGH_CONTRAST_CHOICES, validateHighContrast, type HighContrastChoice } from '../ui/highContrast';
import { errorMessage } from '../i18n/errors';
import type { Language } from '../i18n/strings';

export const THEME_FILE_VERSION = 1;

/** Tema global — sama dengan ThemeChoice di settingsStore. */
export type ThemeChoice = 'system' | 'dark' | 'light';

const THEME_CHOICES: ThemeChoice[] = ['system', 'dark', 'light'];

/** Tiga field tampilan yang dibawa file tema (Fase 28: + kontras tinggi; Fase 29: + ukuran font). */
export interface ThemeSettings {
  theme: ThemeChoice;
  accent: AccentChoice;
  panelThemes: Record<string, PanelTheme>;
  /** Mode kontras tinggi (Fase 28, tri-state Fase 30). Opsional: hilang → 'auto' (file lama tetap bisa dibaca); boolean lama dimigrasikan (true → 'on', false → 'auto'). */
  highContrast?: HighContrastChoice;
  /** Ukuran font aplikasi (Fase 29). Opsional: hilang → 'medium' (file lama tetap bisa dibaca). */
  fontSize?: FontSizeChoice;
}

export const DEFAULT_THEME_SETTINGS: ThemeSettings = {
  theme: 'system',
  accent: { ...DEFAULT_ACCENT },
  panelThemes: {},
  highContrast: 'auto',
  fontSize: 'medium',
};

export interface ThemeFile {
  app: 'BountySwarm';
  kind: 'theme';
  version: number;
  exportedAt: string;
  theme: ThemeSettings;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}

/**
 * Bentuk aksen valid secara ketat: validateAccent() sendiri tidak
 * pernah gagal (mengembalikan default), jadi bentuknya diperiksa
 * di sini sebelum dipakai.
 */
function isValidAccentChoice(input: unknown): input is AccentChoice {
  if (!isRecord(input)) return false;
  if (input.kind === 'preset') {
    return typeof input.preset === 'string' && ACCENT_PRESETS.some((p) => p.id === input.preset);
  }
  if (input.kind === 'custom') {
    return isValidHex(input.hex);
  }
  return false;
}

/** Bentuk panelThemes valid secara ketat: tidak ada panel/nilai yang dibuang validatePanelThemes. */
function isValidPanelThemes(input: unknown): input is Record<string, PanelTheme> {
  if (!isRecord(input)) return false;
  const cleaned = validatePanelThemes(input);
  return Object.keys(cleaned).length === Object.keys(input).length;
}

/** Bangun file tema dari pengaturan aktif. */
export function buildThemeFile(settings: ThemeSettings): ThemeFile {
  return {
    app: 'BountySwarm',
    kind: 'theme',
    version: THEME_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    theme: {
      theme: settings.theme,
      accent: settings.accent,
      panelThemes: { ...settings.panelThemes },
      highContrast: validateHighContrast(settings.highContrast),
      fontSize: settings.fontSize ?? 'medium',
    },
  };
}

/**
 * Validasi file tema. Mengembalikan tema yang sudah divalidasi
 * (field hilang → default), atau daftar pesan kesalahan dalam
 * bahasa yang diminta (default 'id'). Tidak pernah throw.
 */
export function validateThemeFile(
  input: unknown,
  lang: Language = 'id',
): { ok: true; theme: ThemeSettings } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: [errorMessage('theme.notObject', lang)] };
  if (input.app !== 'BountySwarm') errors.push(errorMessage('theme.wrongApp', lang));
  if (input.kind !== 'theme') errors.push(errorMessage('theme.wrongKind', lang));
  if (input.version !== THEME_FILE_VERSION) {
    errors.push(
      errorMessage('theme.unsupportedVersion', lang, { version: String(input.version), supported: THEME_FILE_VERSION }),
    );
  }
  if (typeof input.exportedAt !== 'string' || input.exportedAt.trim() === '') {
    errors.push(errorMessage('theme.invalidExportedAt', lang));
  }
  const theme: ThemeSettings = { ...DEFAULT_THEME_SETTINGS, panelThemes: {} };
  const raw = isRecord(input.theme) ? input.theme : null;
  if (input.theme !== undefined && raw === null) {
    errors.push(errorMessage('theme.invalidTheme', lang));
  } else if (raw !== null) {
    if (raw.theme === undefined) {
      theme.theme = 'system';
    } else if (typeof raw.theme === 'string' && (THEME_CHOICES as string[]).includes(raw.theme)) {
      theme.theme = raw.theme as ThemeChoice;
    } else {
      errors.push(errorMessage('theme.invalidTheme', lang));
    }
    if (raw.accent === undefined) {
      theme.accent = { ...DEFAULT_ACCENT };
    } else if (isValidAccentChoice(raw.accent)) {
      theme.accent = validateAccent(raw.accent);
    } else {
      errors.push(errorMessage('theme.invalidAccent', lang));
    }
    if (raw.panelThemes === undefined) {
      theme.panelThemes = {};
    } else if (isValidPanelThemes(raw.panelThemes)) {
      theme.panelThemes = validatePanelThemes(raw.panelThemes);
    } else {
      errors.push(errorMessage('theme.invalidPanelThemes', lang));
    }
    if (raw.highContrast === undefined) {
      theme.highContrast = 'auto';
    } else if (
      typeof raw.highContrast === 'boolean' ||
      (typeof raw.highContrast === 'string' && (HIGH_CONTRAST_CHOICES as string[]).includes(raw.highContrast))
    ) {
      theme.highContrast = validateHighContrast(raw.highContrast);
    } else {
      errors.push(errorMessage('theme.invalidHighContrast', lang));
    }
    if (raw.fontSize === undefined) {
      theme.fontSize = 'medium';
    } else if (typeof raw.fontSize === 'string' && (FONT_SIZE_CHOICES as string[]).includes(raw.fontSize)) {
      theme.fontSize = validateFontSize(raw.fontSize);
    } else {
      errors.push(errorMessage('theme.invalidFontSize', lang));
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, theme };
}

/** Nama file ekspor, mis. bountyswarm-theme-2026-12-06.json. */
export function themeFilename(now: Date): string {
  return `bountyswarm-theme-${now.toISOString().slice(0, 10)}.json`;
}
