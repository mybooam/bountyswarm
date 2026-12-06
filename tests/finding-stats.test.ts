import { describe, it, expect } from 'vitest';
import { computeStats } from '../src/history/stats';
import type { ScanRecord } from '../src/history/scanHistory';

const rec = (id: string, createdAt: number, target: string, program: string | null, titles: Array<[string, 'critical' | 'high' | 'medium' | 'low' | 'info']>): ScanRecord => ({
  id,
  createdAt,
  target,
  program,
  source: 'llm',
  steps: [],
  findings: titles.map(([title, severity]) => ({ title, severity, confidence: 'high' as const })),
  discarded: [],
  reportMarkdown: '# Laporan',
});

describe('computeStats', () => {
  it('riwayat kosong → semua nol', () => {
    const s = computeStats([]);
    expect(s.totalScans).toBe(0);
    expect(s.totalFindings).toBe(0);
    expect(s.avgFindingsPerScan).toBe(0);
    expect(s.bySeverity).toEqual({ critical: 0, high: 0, medium: 0, low: 0, info: 0 });
    expect(s.byProgram).toEqual([]);
    expect(s.recurring).toEqual([]);
    expect(s.trend).toEqual([]);
  });

  it('menghitung total, severity, program, target, rata-rata', () => {
    const history = [
      rec('a', 1000, '127.0.0.1', null, [['Port 22 terbuka', 'medium'], ['Header hilang', 'low']]),
      rec('b', 2000, 'example.com', 'acme', [['Port 22 terbuka', 'medium'], ['SQLi', 'critical'], ['XSS', 'high']]),
      rec('c', 3000, 'example.com', 'acme', [['Port 22 terbuka', 'medium']]),
    ];
    const s = computeStats(history);
    expect(s.totalScans).toBe(3);
    expect(s.totalFindings).toBe(6);
    expect(s.avgFindingsPerScan).toBe(2);
    expect(s.bySeverity).toEqual({ critical: 1, high: 1, medium: 3, low: 1, info: 0 });
    expect(s.byProgram).toEqual([
      { program: 'acme', scans: 2, findings: 4 },
      { program: '(lokal)', scans: 1, findings: 2 },
    ]);
    expect(s.byTarget[0]).toEqual({ target: 'example.com', scans: 2, findings: 4 });
  });

  it('temuan berulang: judul sama di ≥2 scan (case-insensitive, sekali per scan)', () => {
    const history = [
      rec('a', 1000, '127.0.0.1', null, [['Port 22 Terbuka', 'medium'], ['Port 22 terbuka', 'medium']]),
      rec('b', 2000, '127.0.0.1', null, [['port 22 terbuka', 'medium'], ['Lain', 'low']]),
    ];
    const s = computeStats(history);
    expect(s.recurring).toHaveLength(1);
    expect(s.recurring[0].scans).toBe(2);
    expect(s.recurring[0].title).toBe('Port 22 Terbuka');
  });

  it('tren: 10 terakhir, kronologis', () => {
    const history = Array.from({ length: 12 }, (_, i) =>
      rec(`r${i}`, 1000 + i * 1000, '127.0.0.1', null, i % 2 === 0 ? [['A', 'low']] : []),
    );
    const s = computeStats(history);
    expect(s.trend).toHaveLength(10);
    expect(s.trend[0].id).toBe('r2');
    expect(s.trend[9].id).toBe('r11');
    expect(s.trend[0].findings).toBe(1);
    expect(s.trend[1].findings).toBe(0);
  });
});
