import { describe, it, expect } from 'vitest';
import { diffFindings, summarizeFindings, type ScanFinding } from '../src/history/scanHistory';

const f = (title: string, severity: ScanFinding['severity'] = 'medium', confidence: ScanFinding['confidence'] = 'high'): ScanFinding => ({
  title,
  severity,
  confidence,
});

describe('diffFindings', () => {
  it('membedakan baru / hilang / tetap berdasarkan judul', () => {
    const before = [f('Port 22 terbuka'), f('Header keamanan hilang'), f('SQL injection di /search')];
    const after = [f('Port 22 terbuka'), f('XSS di /cari'), f('SQL injection di /search')];
    const diff = diffFindings(before, after);
    expect(diff.added.map((x) => x.title)).toEqual(['XSS di /cari']);
    expect(diff.removed.map((x) => x.title)).toEqual(['Header keamanan hilang']);
    expect(diff.unchanged.map((x) => x.title).sort()).toEqual(['Port 22 terbuka', 'SQL injection di /search']);
  });

  it('judul dinormalisasi (huruf besar + spasi ganda dianggap sama)', () => {
    const diff = diffFindings([f('Port  22 Terbuka')], [f('port 22 terbuka')]);
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.unchanged).toHaveLength(1);
  });

  it('judul duplikat dalam satu scan dihitung sekali', () => {
    const diff = diffFindings([f('A'), f('A')], [f('A')]);
    expect(diff.unchanged).toHaveLength(1);
  });

  it('dua scan kosong → diff kosong', () => {
    expect(diffFindings([], [])).toEqual({ added: [], removed: [], unchanged: [] });
  });
});

describe('summarizeFindings', () => {
  it('menghitung per severity', () => {
    expect(summarizeFindings([f('a', 'critical'), f('b', 'high'), f('c', 'high'), f('d', 'info')])).toEqual({
      critical: 1,
      high: 2,
      medium: 0,
      low: 0,
      info: 1,
    });
  });
});
