/**
 * Cadangan/pulihkan — MAIN ONLY (fs saja, tanpa import Electron).
 * Membaca bagian-bagian cadangan dari <userData> dan menambahkan
 * baris audit log dari cadangan. Kunci API (keys.enc.json) sengaja
 * TIDAK dibaca di sini — tidak termasuk dalam cadangan.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadScope } from './scopeStore';
import type { ScopeFile } from '../src/scope/scope';
import { loadSchedules } from './schedulesStore';
import { loadHistory } from './scanHistory';
import { DEFAULT_SETTINGS, loadSettings } from './settingsStore';
import type { AuditLine, BackupParts } from '../src/backup/backup';
import { CodedError } from '../src/i18n/errors';

export function auditLogPath(userDataPath: string): string {
  return join(userDataPath, 'logs', 'audit.log');
}

export interface AuditLogRead {
  /** Baris mentah (untuk dedupe). */
  lines: string[];
  /** Baris yang berhasil di-parse. */
  parsed: AuditLine[];
}

export async function readAuditLog(userDataPath: string): Promise<AuditLogRead> {
  let raw = '';
  try {
    raw = await readFile(auditLogPath(userDataPath), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { lines: [], parsed: [] };
    throw new CodedError('audit.unreadable', { detail: (err as Error).message });
  }
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const parsed: AuditLine[] = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj.ts === 'string' && typeof obj.event === 'string') {
        parsed.push({ ts: obj.ts, event: obj.event, detail: obj.detail });
      }
    } catch {
      // Baris rusak dilewati untuk cadangan (baris mentah tetap ada di dedupe).
    }
  }
  return { lines, parsed };
}

/**
 * Baca semua bagian cadangan. Tiap bagian yang hilang/rusak diganti
 * default kosong dan dicatat di `warnings` supaya tidak ada data yang
 * hilang diam-diam saat dicadangkan.
 */
export async function readBackupParts(userDataPath: string): Promise<{ parts: BackupParts; warnings: string[] }> {
  const warnings: string[] = [];
  let scope: ScopeFile = { programs: [] };
  try {
    scope = await loadScope(userDataPath);
  } catch {
    warnings.push('Scope program rusak/hilang — dicadangkan sebagai kosong.');
  }
  let scans: BackupParts['scans'] = [];
  try {
    scans = await loadHistory(userDataPath);
  } catch {
    warnings.push('Riwayat scan rusak/hilang — dicadangkan sebagai kosong.');
  }
  let schedules: BackupParts['schedules'] = [];
  try {
    schedules = await loadSchedules(userDataPath);
  } catch {
    warnings.push('Jadwal scan rusak/hilang — dicadangkan sebagai kosong.');
  }
  let settings = { ...DEFAULT_SETTINGS };
  try {
    settings = await loadSettings(userDataPath);
  } catch {
    warnings.push('Pengaturan rusak/hilang — dicadangkan sebagai default.');
  }
  const audit = await readAuditLog(userDataPath);
  return { parts: { scope, scans, schedules, settings, auditLog: audit.parsed }, warnings };
}

/** Tambahkan baris audit dari cadangan ke log yang ada. Mengembalikan jumlah yang ditambahkan. */
export async function appendAuditLines(userDataPath: string, lines: AuditLine[]): Promise<number> {
  if (lines.length === 0) return 0;
  await mkdir(join(userDataPath, 'logs'), { recursive: true });
  await appendFile(auditLogPath(userDataPath), lines.map((l) => JSON.stringify(l) + '\n').join(''), 'utf-8');
  return lines.length;
}
