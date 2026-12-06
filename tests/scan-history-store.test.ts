import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendScan, deleteScan, loadHistory } from '../electron/scanHistory';
import type { ScanRecord } from '../src/history/scanHistory';

let dir = '';

const record = (id: string, target = '127.0.0.1'): ScanRecord => ({
  id,
  createdAt: Date.now(),
  target,
  program: null,
  source: 'llm',
  steps: [{ stepId: 's1', tool: 'nmap', target, status: 'ok' }],
  findings: [{ title: 'Port 22 terbuka', severity: 'medium', confidence: 'high' }],
  discarded: [],
  reportMarkdown: '# Laporan\n\nIsi.',
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-history-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('scanHistory store', () => {
  it('load tanpa file → kosong; append → load kembali (terbaru di depan)', async () => {
    expect(await loadHistory(dir)).toEqual([]);
    await appendScan(dir, record('a'));
    await appendScan(dir, record('b'));
    const loaded = await loadHistory(dir);
    expect(loaded.map((r) => r.id)).toEqual(['b', 'a']);
    expect(loaded[0].findings).toHaveLength(1);
  });

  it('maks 100 entri: yang terlama dibuang', async () => {
    for (let i = 0; i < 102; i++) {
      await appendScan(dir, record(`r${i}`));
    }
    const loaded = await loadHistory(dir);
    expect(loaded).toHaveLength(100);
    expect(loaded[0].id).toBe('r101');
    expect(loaded.some((r) => r.id === 'r0')).toBe(false);
    expect(loaded.some((r) => r.id === 'r1')).toBe(false);
  });

  it('reportMarkdown dipotong di 20.000 karakter', async () => {
    await appendScan(dir, { ...record('x'), reportMarkdown: 'a'.repeat(25_000) });
    const loaded = await loadHistory(dir);
    expect(loaded[0].reportMarkdown.length).toBe(20_000);
  });

  it('deleteScan menghapus satu entri saja', async () => {
    await appendScan(dir, record('a'));
    await appendScan(dir, record('b'));
    const kept = await deleteScan(dir, 'a');
    expect(kept.map((r) => r.id)).toEqual(['b']);
    expect((await loadHistory(dir)).map((r) => r.id)).toEqual(['b']);
  });

  it('file rusak → error jelas', async () => {
    writeFileSync(join(dir, 'scans.json'), '{rusak');
    await expect(loadHistory(dir)).rejects.toThrow(/tidak bisa dibaca|rusak/);
  });
});
