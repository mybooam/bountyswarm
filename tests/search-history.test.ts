import { describe, it, expect } from 'vitest';
import { EMPTY_FILTERS, filterHistory, historyPrograms, isFiltering } from '../src/history/searchHistory';
import type { ScanRecord } from '../src/history/scanHistory';

const rec = (over: Partial<ScanRecord> = {}): ScanRecord => ({
  id: 'r1',
  createdAt: 1000,
  target: '127.0.0.1',
  program: null,
  source: 'llm',
  steps: [],
  findings: [],
  discarded: [],
  reportMarkdown: '# Laporan',
  ...over,
});

const history = [
  rec({ id: 'a', target: '127.0.0.1', findings: [{ title: 'Port 22 terbuka', severity: 'medium', confidence: 'high' }], reportMarkdown: '# Laporan\n\nPort SSH terbuka.' }),
  rec({ id: 'b', target: 'example.com', program: 'acme', scheduleId: 'sched-1', findings: [{ title: 'XSS di /cari', severity: 'high', confidence: 'medium' }] }),
  rec({ id: 'c', target: 'example.com', program: 'acme', findings: [{ title: 'SQLi di /cari', severity: 'critical', confidence: 'high' }], discarded: [{ title: 'Dugaan CSRF', reason: 'tidak terbukti' }] }),
];

describe('filterHistory', () => {
  it('tanpa filter → semua', () => {
    expect(filterHistory(history, EMPTY_FILTERS)).toHaveLength(3);
    expect(isFiltering(EMPTY_FILTERS)).toBe(false);
  });

  it('teks: case-insensitive, cocok di target/judul/laporan', () => {
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'EXAMPLE' }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'ssh' }).map((r) => r.id)).toEqual(['a']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'csrf' }).map((r) => r.id)).toEqual(['c']);
  });

  it('teks multi-kata = AND (semua kata harus ada)', () => {
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'example cari' }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'example xss' }).map((r) => r.id)).toEqual(['b']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, query: 'example tidakada' })).toHaveLength(0);
  });

  it('filter severity: entri punya ≥1 temuan severity itu', () => {
    expect(filterHistory(history, { ...EMPTY_FILTERS, severity: 'critical' }).map((r) => r.id)).toEqual(['c']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, severity: 'low' })).toHaveLength(0);
  });

  it('filter program: handle atau (lokal)', () => {
    expect(filterHistory(history, { ...EMPTY_FILTERS, program: 'acme' }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterHistory(history, { ...EMPTY_FILTERS, program: '(lokal)' }).map((r) => r.id)).toEqual(['a']);
  });

  it('terjadwal saja', () => {
    expect(filterHistory(history, { ...EMPTY_FILTERS, scheduledOnly: true }).map((r) => r.id)).toEqual(['b']);
  });

  it('kombinasi filter bekerja bersama', () => {
    const f = filterHistory(history, { query: 'cari', severity: 'high', program: 'acme', scheduledOnly: true });
    expect(f.map((r) => r.id)).toEqual(['b']);
  });
});

describe('historyPrograms', () => {
  it('program unik terurut + (lokal)', () => {
    expect(historyPrograms(history)).toEqual(['(lokal)', 'acme']);
  });
});
