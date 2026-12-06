/**
 * Statistik temuan dari riwayat scan — modul murni (tanpa Electron/fs).
 * Semua hitungan berasal dari ScanRecord yang sudah tersimpan; tidak ada
 * data baru yang dikumpulkan.
 */
import type { Severity } from '../agents/crew';
import type { ScanRecord } from './scanHistory';

export interface FindingStats {
  totalScans: number;
  totalFindings: number;
  avgFindingsPerScan: number;
  bySeverity: Record<Severity, number>;
  /** Per program (handle; '(lokal)' untuk scan tanpa program), urut temuan terbanyak. */
  byProgram: Array<{ program: string; scans: number; findings: number }>;
  /** Per target, urut temuan terbanyak (maks 10). */
  byTarget: Array<{ target: string; scans: number; findings: number }>;
  /** Judul temuan yang muncul di ≥2 scan, urut jumlah scan terbanyak. */
  recurring: Array<{ title: string; scans: number; severity: Severity }>;
  /** 10 scan terakhir, kronologis (terlama → terbaru). */
  trend: Array<{ id: string; date: number; findings: number }>;
}

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function computeStats(history: ScanRecord[]): FindingStats {
  const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  let totalFindings = 0;
  const programMap = new Map<string, { scans: number; findings: number }>();
  const targetMap = new Map<string, { scans: number; findings: number }>();
  const titleMap = new Map<string, { scans: number; severity: Severity }>();

  for (const record of history) {
    totalFindings += record.findings.length;
    for (const f of record.findings) bySeverity[f.severity] += 1;
    const programKey = record.program ?? '(lokal)';
    const p = programMap.get(programKey) ?? { scans: 0, findings: 0 };
    p.scans += 1;
    p.findings += record.findings.length;
    programMap.set(programKey, p);
    const t = targetMap.get(record.target) ?? { scans: 0, findings: 0 };
    t.scans += 1;
    t.findings += record.findings.length;
    targetMap.set(record.target, t);
    const seenTitles = new Set<string>();
    for (const f of record.findings) {
      const key = f.title.trim().toLowerCase();
      if (!key || seenTitles.has(key)) continue;
      seenTitles.add(key);
      const entry = titleMap.get(key);
      if (entry) entry.scans += 1;
      else titleMap.set(key, { scans: 1, severity: f.severity });
    }
  }

  const sortDesc = <T extends { findings: number }>(a: T, b: T) => b.findings - a.findings;
  const byProgram = [...programMap.entries()]
    .map(([program, v]) => ({ program, ...v }))
    .sort(sortDesc);
  const byTarget = [...targetMap.entries()]
    .map(([target, v]) => ({ target, ...v }))
    .sort(sortDesc)
    .slice(0, 10);
  const recurring = [...titleMap.entries()]
    .filter(([, v]) => v.scans >= 2)
    .map(([key, v]) => {
      const original = history
        .flatMap((r) => r.findings)
        .find((f) => f.title.trim().toLowerCase() === key);
      return { title: original?.title ?? key, scans: v.scans, severity: v.severity };
    })
    .sort((a, b) => b.scans - a.scans || a.title.localeCompare(b.title));

  const chronological = [...history].sort((a, b) => a.createdAt - b.createdAt);
  const trend = chronological.slice(-10).map((r) => ({ id: r.id, date: r.createdAt, findings: r.findings.length }));

  return {
    totalScans: history.length,
    totalFindings,
    avgFindingsPerScan: history.length === 0 ? 0 : totalFindings / history.length,
    bySeverity,
    byProgram,
    byTarget,
    recurring,
    trend,
  };
}

export { SEVERITIES };
