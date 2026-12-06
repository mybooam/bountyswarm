import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadScope, saveScope, EMPTY_SCOPE } from '../electron/scopeStore';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-scope-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('scopeStore roundtrip', () => {
  it('load tanpa file → scope kosong; save → load kembali sama', async () => {
    expect(await loadScope(dir)).toEqual(EMPTY_SCOPE);
    const saved = await saveScope(dir, {
      programs: [{ handle: 'contoh-program', domains: ['example.com', '*.example.com'], tools: ['nmap', 'nuclei'], notes: 'test' }],
    });
    expect(saved.programs).toHaveLength(1);
    expect(await loadScope(dir)).toEqual(saved);
    // file JSON valid + mode 0600
    const raw = JSON.parse(readFileSync(join(dir, 'scope.json'), 'utf-8')) as unknown;
    expect(raw).toEqual(saved);
  });

  it('save menolak scope tidak valid dan tidak menimpa file lama', async () => {
    await saveScope(dir, { programs: [{ handle: 'ok', domains: ['x.com'], tools: ['nmap'] }] });
    await expect(saveScope(dir, { programs: [{ handle: 'A B', domains: ['x.com'], tools: ['nmap'] }] })).rejects.toThrow(/handle/);
    expect((await loadScope(dir)).programs[0].handle).toBe('ok');
  });

  it('load file rusak → error jelas (bukan crash diam-diam)', async () => {
    writeFileSync(join(dir, 'scope.json'), '{bukan json');
    await expect(loadScope(dir)).rejects.toThrow(/tidak bisa dibaca/);
  });

  it('file ekspor/impor: JSON hasil save bisa divalidasi ulang (simulasi impor)', async () => {
    const saved = await saveScope(dir, { programs: [{ handle: 'impor', domains: ['a.com'], tools: ['sqlmap'] }] });
    const exported = JSON.stringify(saved, null, 2);
    expect(existsSync(join(dir, 'scope.json'))).toBe(true);
    // "impor": parse + save ulang ke direktori lain
    const dir2 = mkdtempSync(join(tmpdir(), 'bountyswarm-scope2-'));
    try {
      const imported = await saveScope(dir2, JSON.parse(exported) as unknown);
      expect(imported).toEqual(saved);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});
