/**
 * Ringkasan mingguan — modul murni (tanpa Electron/fs).
 *
 * "Minggu" di sini adalah jendela bergulir: 7 hari terakhir vs 7 hari
 * sebelumnya (bukan minggu kalender) — supaya ringkasan selalu bermakna
 * meski aplikasi dibuka tidak teratur. Semua angka berasal dari riwayat
 * scan yang sudah ada; tidak ada data baru yang dikumpulkan.
 */
import type { Severity } from '../agents/crew';
import type { ScanRecord } from './scanHistory';
import { diffFindings } from './scanHistory';
import { localeFor, t, type Language } from '../i18n/strings';

export interface WeeklySummary {
  /** Awal jendela minggu ini (epoch ms). */
  weekStart: number;
  /** Akhir jendela (epoch ms, = sekarang saat dihitung). */
  weekEnd: number;
  scansThisWeek: number;
  scansPrevWeek: number;
  findingsThisWeek: number;
  findingsPrevWeek: number;
  bySeverity: Record<Severity, number>;
  /** Temuan yang muncul minggu ini tapi tidak ada minggu lalu. */
  newFindings: Array<{ title: string; severity: Severity }>;
  /** Temuan minggu lalu yang tidak muncul lagi minggu ini. */
  goneFindings: Array<{ title: string; severity: Severity }>;
  /** Temuan yang ada di kedua minggu. */
  recurringFindings: Array<{ title: string; severity: Severity }>;
  topTargets: Array<{ target: string; scans: number; findings: number }>;
  /** Scan + temuan per hari dalam 7 hari terakhir (terlama → terbaru). */
  scansByDay: Array<{ date: number; scans: number; findings: number }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function computeWeeklySummary(history: ScanRecord[], nowMs = Date.now()): WeeklySummary {
  const weekStart = nowMs - 7 * DAY_MS;
  const prevStart = nowMs - 14 * DAY_MS;
  const thisWeek = history.filter((r) => r.createdAt >= weekStart && r.createdAt <= nowMs);
  const prevWeek = history.filter((r) => r.createdAt >= prevStart && r.createdAt < weekStart);

  const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  let findingsThisWeek = 0;
  for (const r of thisWeek) {
    findingsThisWeek += r.findings.length;
    for (const f of r.findings) bySeverity[f.severity] += 1;
  }
  const findingsPrevWeek = prevWeek.reduce((n, r) => n + r.findings.length, 0);

  const diff = diffFindings(
    prevWeek.flatMap((r) => r.findings),
    thisWeek.flatMap((r) => r.findings),
  );
  const newFindings = diff.added.map((f) => ({ title: f.title, severity: f.severity }));
  const goneFindings = diff.removed.map((f) => ({ title: f.title, severity: f.severity }));
  const recurringFindings = diff.unchanged.map((f) => ({ title: f.title, severity: f.severity }));

  const targetMap = new Map<string, { scans: number; findings: number }>();
  for (const r of thisWeek) {
    const t = targetMap.get(r.target) ?? { scans: 0, findings: 0 };
    t.scans += 1;
    t.findings += r.findings.length;
    targetMap.set(r.target, t);
  }
  const topTargets = [...targetMap.entries()]
    .map(([target, v]) => ({ target, ...v }))
    .sort((a, b) => b.findings - a.findings)
    .slice(0, 5);

  const scansByDay: WeeklySummary['scansByDay'] = [];
  for (let i = 6; i >= 0; i--) {
    const dayStart = new Date(nowMs - i * DAY_MS);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = dayStart.getTime() + DAY_MS;
    const dayRecords = thisWeek.filter((r) => r.createdAt >= dayStart.getTime() && r.createdAt < dayEnd);
    scansByDay.push({
      date: dayStart.getTime(),
      scans: dayRecords.length,
      findings: dayRecords.reduce((n, r) => n + r.findings.length, 0),
    });
  }

  return {
    weekStart,
    weekEnd: nowMs,
    scansThisWeek: thisWeek.length,
    scansPrevWeek: prevWeek.length,
    findingsThisWeek,
    findingsPrevWeek,
    bySeverity,
    newFindings,
    goneFindings,
    recurringFindings,
    topTargets,
    scansByDay,
  };
}

/** Render ringkasan sebagai Markdown (untuk ekspor via IPC export-report). Fase 24 — param bahasa, default 'id'. */
export function weeklySummaryMarkdown(s: WeeklySummary, lang: Language = 'id'): string {
  const locale = localeFor(lang);
  const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' });
  const delta = (now: number, prev: number) => {
    const d = now - prev;
    return d === 0 ? t(lang, 'weekly.mdSame') : d > 0 ? t(lang, 'weekly.mdDeltaPlus', { d }) : t(lang, 'weekly.mdDeltaMinus', { d });
  };
  const lines: string[] = [
    `# ${t(lang, 'weekly.mdTitle')}`,
    ``,
    t(lang, 'weekly.mdPeriod', { start: fmtDate(s.weekStart), end: fmtDate(s.weekEnd) }),
    ``,
    `## ${t(lang, 'weekly.mdSummary')}`,
    ``,
    `- ${t(lang, 'weekly.mdScans', { n: s.scansThisWeek, delta: delta(s.scansThisWeek, s.scansPrevWeek) })}`,
    `- ${t(lang, 'weekly.mdFindings', { n: s.findingsThisWeek, delta: delta(s.findingsThisWeek, s.findingsPrevWeek) })}`,
    `- ${t(lang, 'weekly.mdBySeverity', { critical: s.bySeverity.critical, high: s.bySeverity.high, medium: s.bySeverity.medium, low: s.bySeverity.low, info: s.bySeverity.info })}`,
    ``,
  ];
  if (s.newFindings.length > 0) {
    lines.push(`## ${t(lang, 'weekly.mdNew', { n: s.newFindings.length })}`, ``);
    for (const f of s.newFindings) lines.push(`- [${f.severity}] ${f.title}`);
    lines.push(``);
  }
  if (s.goneFindings.length > 0) {
    lines.push(`## ${t(lang, 'weekly.mdGone', { n: s.goneFindings.length })}`, ``);
    for (const f of s.goneFindings) lines.push(`- [${f.severity}] ${f.title}`);
    lines.push(``);
  }
  if (s.recurringFindings.length > 0) {
    lines.push(`## ${t(lang, 'weekly.mdRecurring', { n: s.recurringFindings.length })}`, ``);
    for (const f of s.recurringFindings) lines.push(`- [${f.severity}] ${f.title}`);
    lines.push(``);
  }
  if (s.topTargets.length > 0) {
    lines.push(`## ${t(lang, 'weekly.mdTopTargets')}`, ``);
    for (const tg of s.topTargets) lines.push(`- ${t(lang, 'weekly.mdTargetLine', { target: tg.target, scans: tg.scans, findings: tg.findings })}`);
    lines.push(``);
  }
  lines.push(`## ${t(lang, 'weekly.mdPerDay')}`, ``);
  for (const d of s.scansByDay) lines.push(`- ${t(lang, 'weekly.mdDayLine', { date: fmtDate(d.date), scans: d.scans, findings: d.findings })}`);
  lines.push(``, t(lang, 'weekly.mdFooter'));
  return lines.join('\n');
}
