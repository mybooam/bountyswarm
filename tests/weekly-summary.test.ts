import { describe, it, expect } from 'vitest';
import { computeWeeklySummary, weeklySummaryMarkdown } from '../src/history/weeklySummary';
import type { ScanRecord } from '../src/history/scanHistory';

const NOW = new Date(2026, 11, 6, 12, 0).getTime(); // 6 Des 2026 12:00 lokal
const DAY = 24 * 60 * 60 * 1000;

const rec = (id: string, createdAt: number, target: string, titles: Array<[string, 'critical' | 'high' | 'medium' | 'low' | 'info']>): ScanRecord => ({
  id,
  createdAt,
  target,
  program: null,
  source: 'llm',
  steps: [],
  findings: titles.map(([title, severity]) => ({ title, severity, confidence: 'high' as const })),
  discarded: [],
  reportMarkdown: '# Laporan',
});

describe('computeWeeklySummary', () => {
  it('riwayat kosong → semua nol + 7 baris per hari', () => {
    const s = computeWeeklySummary([], NOW);
    expect(s.scansThisWeek).toBe(0);
    expect(s.scansPrevWeek).toBe(0);
    expect(s.findingsThisWeek).toBe(0);
    expect(s.newFindings).toEqual([]);
    expect(s.goneFindings).toEqual([]);
    expect(s.recurringFindings).toEqual([]);
    expect(s.scansByDay).toHaveLength(7);
    expect(s.scansByDay.every((d) => d.scans === 0 && d.findings === 0)).toBe(true);
  });

  it('minggu ini vs minggu lalu: baru / hilang / berulang + severity', () => {
    const history = [
      rec('p1', NOW - 11 * DAY, '127.0.0.1', [['Port 22 terbuka', 'medium'], ['SQLi di /cari', 'critical']]),
      rec('t1', NOW - 5 * DAY, '127.0.0.1', [['Port 22 terbuka', 'medium']]),
      rec('t2', NOW - 1 * DAY, 'example.com', [['XSS di /cari', 'high']]),
      rec('t3', NOW - 3 * DAY, 'example.com', [['Header hilang', 'low']]),
    ];
    const s = computeWeeklySummary(history, NOW);
    expect(s.scansThisWeek).toBe(3);
    expect(s.scansPrevWeek).toBe(1);
    expect(s.findingsThisWeek).toBe(3);
    expect(s.findingsPrevWeek).toBe(2);
    expect(s.bySeverity).toEqual({ critical: 0, high: 1, medium: 1, low: 1, info: 0 });
    expect(s.newFindings.map((f) => f.title).sort()).toEqual(['Header hilang', 'XSS di /cari']);
    expect(s.goneFindings).toEqual([{ title: 'SQLi di /cari', severity: 'critical' }]);
    expect(s.recurringFindings).toEqual([{ title: 'Port 22 terbuka', severity: 'medium' }]);
    expect(s.topTargets[0]).toEqual({ target: 'example.com', scans: 2, findings: 2 });
    // Per hari: t1 (5 hari lalu), t3 (3 hari lalu), t2 (1 hari lalu).
    expect(s.scansByDay.filter((d) => d.scans > 0)).toHaveLength(3);
    expect(s.scansByDay.reduce((n, d) => n + d.scans, 0)).toBe(3);
  });

  it('scan tepat di batas jendela masuk minggu ini', () => {
    const s = computeWeeklySummary([rec('b', NOW - 7 * DAY, '127.0.0.1', [['A', 'low']])], NOW);
    expect(s.scansThisWeek).toBe(1);
    expect(s.scansPrevWeek).toBe(0);
  });
});

describe('weeklySummaryMarkdown', () => {
  it('berisi periode, angka, dan bagian baru/hilang/berulang', () => {
    const history = [
      rec('p1', NOW - 11 * DAY, '127.0.0.1', [['Lama', 'low']]),
      rec('t1', NOW - 1 * DAY, '127.0.0.1', [['Baru', 'high']]),
    ];
    const md = weeklySummaryMarkdown(computeWeeklySummary(history, NOW));
    expect(md).toContain('# Ringkasan Mingguan BountySwarm');
    expect(md).toContain('Temuan baru (1)');
    expect(md).toContain('- [high] Baru');
    expect(md).toContain('Tidak muncul lagi (1)');
    expect(md).toContain('- [low] Lama');
    expect(md).toContain('Dibuat oleh BountySwarm');
  });

  it('Fase 24 — lang=en merender judul + bagian dalam bahasa Inggris', () => {
    const history = [
      rec('p1', NOW - 11 * DAY, '127.0.0.1', [['Lama', 'low']]),
      rec('t1', NOW - 1 * DAY, '127.0.0.1', [['Baru', 'high']]),
    ];
    const md = weeklySummaryMarkdown(computeWeeklySummary(history, NOW), 'en');
    expect(md).toContain('# BountySwarm Weekly Summary');
    expect(md).toContain('New findings (1)');
    expect(md).toContain('No longer appearing (1)');
    expect(md).toContain('Made by BountySwarm');
    expect(md).not.toContain('Ringkasan Mingguan');
  });
});
