/**
 * Pencarian & filter riwayat scan — modul murni (tanpa Electron/fs).
 *
 * Aturan pencocokan:
 * - Teks: tiap kata (dipisah spasi) harus muncul di suatu tempat pada
 *   entri (target, program, judul temuan, judul yang disaring, atau isi
 *   draf laporan) — case-insensitive. Satu kata = substring biasa.
 * - Severity: entri cocok bila punya ≥1 temuan dengan severity itu.
 * - Program: cocok persis dengan handle program, atau '(lokal)' untuk
 *   scan tanpa program.
 * - Terjadwal saja: hanya entri yang berasal dari jadwal (scheduleId ada).
 */
import type { Severity } from '../agents/crew';
import type { ScanRecord } from './scanHistory';

export interface HistoryFilters {
  query: string;
  severity: Severity | 'all';
  program: string | 'all';
  scheduledOnly: boolean;
}

export const EMPTY_FILTERS: HistoryFilters = { query: '', severity: 'all', program: 'all', scheduledOnly: false };

export function isFiltering(filters: HistoryFilters): boolean {
  return filters.query.trim() !== '' || filters.severity !== 'all' || filters.program !== 'all' || filters.scheduledOnly;
}

/** Daftar program unik dari riwayat (handle + '(lokal)' bila ada scan lokal). */
export function historyPrograms(history: ScanRecord[]): string[] {
  const set = new Set<string>();
  for (const r of history) set.add(r.program ?? '(lokal)');
  return [...set].sort();
}

function haystack(record: ScanRecord): string {
  return [
    record.target,
    record.program ?? '(lokal)',
    record.source,
    ...record.findings.map((f) => f.title),
    ...record.discarded.map((d) => d.title),
    record.reportMarkdown,
  ]
    .join('\n')
    .toLowerCase();
}

export function filterHistory(history: ScanRecord[], filters: HistoryFilters): ScanRecord[] {
  const words = filters.query.toLowerCase().split(/\s+/).filter(Boolean);
  return history.filter((record) => {
    if (filters.scheduledOnly && !record.scheduleId) return false;
    if (filters.program !== 'all' && (record.program ?? '(lokal)') !== filters.program) return false;
    if (filters.severity !== 'all' && !record.findings.some((f) => f.severity === filters.severity)) return false;
    if (words.length > 0) {
      const hay = haystack(record);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}
