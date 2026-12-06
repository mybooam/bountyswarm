import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countTemplates, getTemplatesStatus } from '../electron/mcp/nuclei';

let bundledDir = '';
let officialDir = '';
const OLD_BUNDLED = process.env.NUCLEI_TEMPLATES_DIR;
const OLD_OFFICIAL = process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;

beforeEach(() => {
  bundledDir = mkdtempSync(join(tmpdir(), 'bountyswarm-bundled-'));
  mkdirSync(join(bundledDir, 'http'), { recursive: true });
  writeFileSync(join(bundledDir, 'http', 'technologies.yaml'), 'id: x\n');
  writeFileSync(join(bundledDir, 'http', 'readme.md'), 'bukan template\n');
  officialDir = mkdtempSync(join(tmpdir(), 'bountyswarm-official-'));
  mkdirSync(join(officialDir, 'http', 'technologies'), { recursive: true });
  writeFileSync(join(officialDir, 'http', 'technologies', 'a.yaml'), 'id: a\n');
  writeFileSync(join(officialDir, 'http', 'technologies', 'b.yml'), 'id: b\n');
  writeFileSync(join(officialDir, 'http', 'other.yaml'), 'id: c\n');
  writeFileSync(join(officialDir, 'notes.txt'), 'bukan template\n');
  process.env.NUCLEI_TEMPLATES_DIR = bundledDir;
  process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = officialDir;
});

afterEach(() => {
  if (OLD_BUNDLED === undefined) delete process.env.NUCLEI_TEMPLATES_DIR;
  else process.env.NUCLEI_TEMPLATES_DIR = OLD_BUNDLED;
  if (OLD_OFFICIAL === undefined) delete process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;
  else process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = OLD_OFFICIAL;
  rmSync(bundledDir, { recursive: true, force: true });
  rmSync(officialDir, { recursive: true, force: true });
});

describe('countTemplates', () => {
  it('menghitung .yaml/.yml rekursif, mengabaikan file lain', async () => {
    expect((await countTemplates(officialDir)).count).toBe(3);
    expect((await countTemplates(bundledDir)).count).toBe(1);
  });

  it('direktori tidak ada → 0', async () => {
    expect((await countTemplates(join(tmpdir(), 'tidak-ada-bountyswarm'))).count).toBe(0);
  });
});

describe('getTemplatesStatus', () => {
  it('mengembalikan jumlah bawaan + resmi dari env', async () => {
    const status = await getTemplatesStatus();
    expect(status.bundledCount).toBe(1);
    expect(status.officialCount).toBe(3);
    expect(status.bundledDir).toBe(bundledDir);
    expect(status.officialDir).toBe(officialDir);
  });
});
