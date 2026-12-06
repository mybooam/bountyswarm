import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHackerOneReports, saveHackerOneReports } from '../electron/hackeroneReportsStore';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-h1reports-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const report = {
  id: '1234567',
  title: 'XSS di halaman pencarian',
  state: 'triaged',
  severityRating: 'high',
  teamHandle: 'acme',
  createdAt: '2026-12-01T10:00:00.000Z',
  triagedAt: null,
  closedAt: null,
  totalAwardedAmount: null,
  url: 'https://hackerone.com/reports/1234567',
};

describe('hackeroneReportsStore', () => {
  it('tanpa file → kosong', async () => {
    expect(await loadHackerOneReports(dir)).toEqual({ importedAt: null, reports: [] });
  });

  it('save → load kembali sama', async () => {
    const saved = await saveHackerOneReports(dir, { importedAt: 1000, reports: [report] });
    expect(saved.importedAt).toBe(1000);
    expect(saved.reports).toHaveLength(1);
    expect(await loadHackerOneReports(dir)).toEqual(saved);
  });

  it('file rusak → error jelas', async () => {
    writeFileSync(join(dir, 'hackerone-reports.json'), '{rusak');
    await expect(loadHackerOneReports(dir)).rejects.toThrow(/rusak/);
  });

  it('laporan tanpa id → ditolak saat simpan', async () => {
    await expect(saveHackerOneReports(dir, { reports: [{ title: 'x' }] })).rejects.toThrow(/tidak valid/);
  });
});
