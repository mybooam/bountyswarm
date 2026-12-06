import { describe, it, expect } from 'vitest';
import { CSV_HEADERS, csvFilename, escapeCsvField, historyToCsv } from '../src/history/csvExport';
import type { ScanRecord } from '../src/history/scanHistory';

const rec = (over: Partial<ScanRecord> = {}): ScanRecord => ({
  id: 'r1',
  createdAt: new Date('2026-12-05T10:00:00Z').getTime(),
  target: '127.0.0.1',
  program: null,
  source: 'llm',
  steps: [{ stepId: 's1', tool: 'nmap', target: '127.0.0.1', status: 'ok' }],
  findings: [],
  discarded: [],
  reportMarkdown: '# Laporan',
  ...over,
});

describe('escapeCsvField', () => {
  it('field polos tidak berubah; koma/kutip/newline dikutip', () => {
    expect(escapeCsvField('abc')).toBe('abc');
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('a"b')).toBe('"a""b"');
    expect(escapeCsvField('a\nb')).toBe('"a\nb"');
  });
});

describe('historyToCsv', () => {
  it('riwayat kosong → hanya header', () => {
    const csv = historyToCsv([]);
    expect(csv).toBe(`${CSV_HEADERS.join(',')}\n`);
  });

  it('satu baris per temuan + discarded, kolom lengkap', () => {
    const csv = historyToCsv([
      rec({
        id: 'r1',
        program: 'acme',
        scheduleId: 'sched-1',
        findings: [{ title: 'Port 22 terbuka', severity: 'medium', confidence: 'high' }],
        discarded: [{ title: 'Dugaan XSS', reason: 'tidak terverifikasi' }],
      }),
    ]);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(CSV_HEADERS.join(','));
    expect(lines[1]).toContain('finding,Port 22 terbuka,medium,high,');
    expect(lines[1]).toContain('r1,2026-12-05T10:00:00.000Z,127.0.0.1,acme,ya,llm,nmap,127.0.0.1,ok');
    expect(lines[2]).toContain('discarded,Dugaan XSS,,,tidak terverifikasi');
  });

  it('scan tanpa temuan → satu baris kosong', () => {
    const csv = historyToCsv([rec({ id: 'r2' })]);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('r2,2026-12-05T10:00:00.000Z,127.0.0.1,,tidak,llm,nmap,127.0.0.1,ok,,,,,');
  });

  it('judul dengan koma/kutip/newline dikutip dengan benar', () => {
    const csv = historyToCsv([
      rec({ findings: [{ title: 'XSS di "/cari", param q', severity: 'high', confidence: 'medium' }] }),
    ]);
    expect(csv).toContain('"XSS di ""/cari"", param q"');
  });
});

describe('csvFilename', () => {
  it('format bountyswarm-riwayat-YYYY-MM-DD.csv', () => {
    expect(csvFilename(new Date(2026, 11, 6))).toBe('bountyswarm-riwayat-2026-12-06.csv');
  });
});
