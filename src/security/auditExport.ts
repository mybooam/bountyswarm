/**
 * Ekspor audit log — modul murni (tanpa Electron/fs).
 *
 * Log audit tersimpan sebagai JSON lines (`{ts, event, detail}`).
 * Dua format ekspor:
 * - JSONL: satu baris JSON per kejadian (salinan paling setia).
 * - CSV: kolom ts,event,detail (detail = JSON dalam satu field) —
 *   enak dibuka di spreadsheet.
 */
import type { AuditLine } from '../backup/backup';
import { escapeCsvField } from '../history/csvExport';

export type AuditExportFormat = 'jsonl' | 'csv';

export const AUDIT_CSV_HEADERS = ['ts', 'event', 'detail'] as const;

/** Satu baris JSON per kejadian, diakhiri newline. */
export function auditLogToJsonl(lines: AuditLine[]): string {
  if (lines.length === 0) return '';
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/** CSV RFC 4180: header + satu baris per kejadian. */
export function auditLogToCsv(lines: AuditLine[]): string {
  const header = AUDIT_CSV_HEADERS.join(',');
  const rows = lines.map((l) =>
    [l.ts, l.event, JSON.stringify(l.detail ?? {})].map(escapeCsvField).join(','),
  );
  return [header, ...rows].join('\n') + '\n';
}

export function auditLogToFormat(lines: AuditLine[], format: AuditExportFormat): string {
  return format === 'csv' ? auditLogToCsv(lines) : auditLogToJsonl(lines);
}

/** Nama file default: bountyswarm-audit-YYYY-MM-DD.jsonl|.csv (tanggal lokal). */
export function auditLogFilename(now: Date, format: AuditExportFormat): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `bountyswarm-audit-${y}-${m}-${d}.${format}`;
}

/** Ringkasan untuk UI: jumlah baris + rentang waktu (null bila kosong). */
export function auditLogInfo(lines: AuditLine[]): { lines: number; firstTs: string | null; lastTs: string | null } {
  if (lines.length === 0) return { lines: 0, firstTs: null, lastTs: null };
  return { lines: lines.length, firstTs: lines[0].ts, lastTs: lines[lines.length - 1].ts };
}
