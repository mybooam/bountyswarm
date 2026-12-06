/**
 * Cadangan/pulihkan data BountySwarm — modul murni (tanpa Electron/fs).
 *
 * Format cadangan: satu file JSON {app, version, exportedAt, scope,
 * scans, schedules, settings, auditLog}. Kunci API TIDAK termasuk —
 * keys.enc.json terikat ke keyring mesin ini (safeStorage) dan tidak
 * bisa dipulihkan di mesin lain; bagian itu sengaja tidak dicadangkan.
 *
 * Pulihkan bersifat "semua-atau-tidak-sama-sekali": bila satu bagian
 * tidak valid, TIDAK ADA yang ditulis. Entri audit log dari cadangan
 * DITAMBAHKAN ke log yang ada (bukan mengganti) supaya jejak audit
 * tidak hilang; duplikat baris yang sama persis dilewati.
 */
import { validateScopeFile, type ScopeFile } from '../scope/scope';
import { validateScheduleList, type Schedule } from '../schedules/schedules';
import { MAX_HISTORY_RECORDS, type ScanRecord } from '../history/scanHistory';
import { SEVERITIES } from '../history/stats';
import { validatePanelThemes, type PanelTheme } from '../ui/panelThemes';
import { validateAccent, type AccentChoice } from '../ui/accentColors';
import { validateFontSize, type FontSizeChoice } from '../ui/fontSize';
import { validateHighContrast, type HighContrastChoice } from '../ui/highContrast';
import { isLanguage, type Language } from '../i18n/strings';
import { CodedError, errorMessage } from '../i18n/errors';
import type { Severity } from '../agents/crew';

export const BACKUP_VERSION = 1;
export const MAX_AUDIT_LINES_IN_BACKUP = 5000;

export interface BackupSettings {
  notificationsEnabled: boolean;
  theme: 'system' | 'dark' | 'light';
  focusMode: boolean;
  /** Fase 20 — periksa pembaruan saat aplikasi dibuka. Cadangan lama (Fase 18) tidak punya field ini → default true saat dipulihkan. */
  updatesEnabled: boolean;
  /** Fase 23 — tema per-panel. Cadangan lama tidak punya field ini → default {} saat dipulihkan. */
  panelThemes: Record<string, PanelTheme>;
  /** Fase 24 — bahasa UI. Cadangan lama tidak punya field ini → default 'id' saat dipulihkan. */
  language: Language;
  /** Fase 26 — warna aksen. Cadangan lama tidak punya field ini → default preset biru saat dipulihkan. */
  accent: AccentChoice;
  /** Fase 28 — mode kontras tinggi (tri-state Fase 30). Cadangan lama tidak punya field ini → default 'auto' saat dipulihkan; boolean lama dimigrasikan (true → 'on', false → 'auto'). */
  highContrast: HighContrastChoice;
  /** Fase 29 — ukuran font aplikasi. Cadangan lama tidak punya field ini → default 'medium' saat dipulihkan. */
  fontSize: FontSizeChoice;
}

export interface AuditLine {
  ts: string;
  event: string;
  detail?: unknown;
}

export interface BackupParts {
  scope: ScopeFile;
  scans: ScanRecord[];
  schedules: Schedule[];
  settings: BackupSettings;
  auditLog: AuditLine[];
}

export interface BackupFile extends BackupParts {
  app: 'BountySwarm';
  version: 1;
  exportedAt: number;
}

export function buildBackupFile(parts: BackupParts, nowMs = Date.now()): BackupFile {
  return {
    app: 'BountySwarm',
    version: BACKUP_VERSION,
    exportedAt: nowMs,
    scope: parts.scope,
    scans: parts.scans.slice(0, MAX_HISTORY_RECORDS),
    schedules: parts.schedules,
    settings: parts.settings,
    // Hanya 5000 baris audit terakhir — log bisa tumbuh tanpa batas.
    auditLog: parts.auditLog.slice(-MAX_AUDIT_LINES_IN_BACKUP),
  };
}

/** Nama file default: bountyswarm-cadangan-YYYY-MM-DD.json (tanggal lokal). */
export function backupFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `bountyswarm-cadangan-${y}-${m}-${d}.json`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateScans(input: unknown): ScanRecord[] {
  if (!Array.isArray(input)) throw new CodedError('backup.notArray');
  if (input.length > MAX_HISTORY_RECORDS) throw new CodedError('backup.tooManyScans', { max: MAX_HISTORY_RECORDS });
  return input.map((r, i) => {
    if (!isRecord(r)) throw new CodedError('backup.scanNotObject', { index: i + 1 });
    if (typeof r.id !== 'string' || r.id === '') throw new CodedError('backup.scanInvalidId', { index: i + 1 });
    if (typeof r.createdAt !== 'number') throw new CodedError('backup.scanInvalidCreatedAt', { index: i + 1 });
    if (typeof r.target !== 'string' || r.target === '') throw new CodedError('backup.scanInvalidTarget', { index: i + 1 });
    if (typeof r.source !== 'string') throw new CodedError('backup.scanInvalidSource', { index: i + 1 });
    if (!Array.isArray(r.steps) || !Array.isArray(r.findings) || !Array.isArray(r.discarded)) {
      throw new CodedError('backup.scanInvalidArrays', { index: i + 1 });
    }
    for (const f of r.findings as unknown[]) {
      if (!isRecord(f) || typeof f.title !== 'string' || !(SEVERITIES as string[]).includes(String(f.severity))) {
        throw new CodedError('backup.scanInvalidFinding', { index: i + 1 });
      }
    }
    if (typeof r.reportMarkdown !== 'string') throw new CodedError('backup.scanInvalidReport', { index: i + 1 });
    return r as unknown as ScanRecord;
  });
}

function validateSettings(input: unknown): BackupSettings {
  if (!isRecord(input)) throw new CodedError('backup.settingsNotObject');
  if (typeof input.notificationsEnabled !== 'boolean') throw new CodedError('backup.settingsInvalidFlag');
  if (!['system', 'dark', 'light'].includes(String(input.theme))) throw new CodedError('backup.settingsInvalidTheme');
  if (typeof input.focusMode !== 'boolean') throw new CodedError('backup.settingsInvalidFocus');
  return {
    notificationsEnabled: input.notificationsEnabled,
    theme: input.theme as BackupSettings['theme'],
    focusMode: input.focusMode,
    updatesEnabled: typeof input.updatesEnabled === 'boolean' ? input.updatesEnabled : true,
    panelThemes: validatePanelThemes(input.panelThemes),
    language: isLanguage(input.language) ? input.language : 'id',
    accent: validateAccent(input.accent),
    highContrast: validateHighContrast(input.highContrast),
    fontSize: validateFontSize(input.fontSize),
  };
}

function validateAuditLog(input: unknown): AuditLine[] {
  if (!Array.isArray(input)) throw new CodedError('backup.auditNotArray');
  if (input.length > MAX_AUDIT_LINES_IN_BACKUP) throw new CodedError('backup.auditTooMany', { max: MAX_AUDIT_LINES_IN_BACKUP });
  return input.map((l, i) => {
    if (!isRecord(l) || typeof l.ts !== 'string' || typeof l.event !== 'string') {
      throw new CodedError('backup.auditInvalidLine', { index: i + 1 });
    }
    return { ts: l.ts, event: l.event, detail: l.detail };
  });
}

/**
 * Validasi file cadangan. Mengembalikan backup yang sudah divalidasi,
 * atau daftar pesan kesalahan dalam bahasa yang diminta (default 'id').
 * Tidak melempar.
 */
export function validateBackupFile(
  input: unknown,
  lang: Language = 'id',
): { ok: true; backup: BackupFile } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: [errorMessage('backup.notObject', lang)] };
  if (input.app !== 'BountySwarm') errors.push(errorMessage('backup.wrongApp', lang));
  if (input.version !== BACKUP_VERSION) {
    errors.push(errorMessage('backup.unsupportedVersion', lang, { version: String(input.version), supported: BACKUP_VERSION }));
  }
  if (typeof input.exportedAt !== 'number') errors.push(errorMessage('backup.invalidExportedAt', lang));
  let scope: ScopeFile | null = null;
  let scans: ScanRecord[] | null = null;
  let schedules: Schedule[] | null = null;
  let settings: BackupSettings | null = null;
  let auditLog: AuditLine[] | null = null;
  try {
    scope = validateScopeFile(input.scope);
  } catch (e) {
    errors.push(e instanceof CodedError ? errorMessage(e.code, lang, e.params) : errorMessage('backup.scopeInvalid', lang));
  }
  try {
    scans = validateScans(input.scans);
  } catch (e) {
    errors.push(e instanceof CodedError ? errorMessage(e.code, lang, e.params) : errorMessage('backup.historyInvalid', lang));
  }
  try {
    schedules = validateScheduleList({ schedules: input.schedules });
  } catch (e) {
    errors.push(e instanceof CodedError ? errorMessage(e.code, lang, e.params) : errorMessage('backup.schedulesInvalid', lang));
  }
  try {
    settings = validateSettings(input.settings);
  } catch (e) {
    errors.push(e instanceof CodedError ? errorMessage(e.code, lang, e.params) : errorMessage('backup.settingsInvalid', lang));
  }
  try {
    auditLog = validateAuditLog(input.auditLog);
  } catch (e) {
    errors.push(e instanceof CodedError ? errorMessage(e.code, lang, e.params) : errorMessage('backup.auditInvalid', lang));
  }
  if (errors.length > 0 || !scope || !scans || !schedules || !settings || !auditLog) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    backup: {
      app: 'BountySwarm',
      version: BACKUP_VERSION,
      exportedAt: input.exportedAt as number,
      scope,
      scans,
      schedules,
      settings,
      auditLog,
    },
  };
}

/** Baris audit baru = yang belum ada di log saat ini (bandingkan isi baris penuh). */
export function auditLinesToAppend(existingLines: string[], backupLines: AuditLine[]): AuditLine[] {
  const existing = new Set(existingLines.map((l) => l.trim()).filter(Boolean));
  return backupLines.filter((l) => !existing.has(JSON.stringify(l)));
}

export type { Severity };
