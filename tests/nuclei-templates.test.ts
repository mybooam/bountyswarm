import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTemplateArg, runNuclei } from '../electron/mcp/nuclei';

let fixtureDir = '';
let officialDir = '';
const OLD_BUNDLED = process.env.NUCLEI_TEMPLATES_DIR;
const OLD_OFFICIAL = process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;

beforeEach(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), 'bountyswarm-templates-'));
  mkdirSync(join(fixtureDir, 'http'), { recursive: true });
  writeFileSync(join(fixtureDir, 'http', 'technologies.yaml'), 'id: http-technologies\n');
  officialDir = mkdtempSync(join(tmpdir(), 'bountyswarm-official-'));
  process.env.NUCLEI_TEMPLATES_DIR = fixtureDir;
  process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = officialDir;
});

afterEach(() => {
  if (OLD_BUNDLED === undefined) delete process.env.NUCLEI_TEMPLATES_DIR;
  else process.env.NUCLEI_TEMPLATES_DIR = OLD_BUNDLED;
  if (OLD_OFFICIAL === undefined) delete process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;
  else process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = OLD_OFFICIAL;
  rmSync(fixtureDir, { recursive: true, force: true });
  rmSync(officialDir, { recursive: true, force: true });
});

describe('resolveTemplateArg', () => {
  it('memetakan ID bawaan ke file template bila resmi belum ada', () => {
    expect(resolveTemplateArg('http/technologies')).toBe(join(fixtureDir, 'http', 'technologies.yaml'));
  });

  it('resmi didahulukan: direktori resmi menang atas file bawaan', () => {
    mkdirSync(join(officialDir, 'http', 'technologies'), { recursive: true });
    expect(resolveTemplateArg('http/technologies')).toBe(join(officialDir, 'http', 'technologies'));
  });

  it('resmi didahulukan: file resmi menang atas file bawaan', () => {
    mkdirSync(join(officialDir, 'http'), { recursive: true });
    writeFileSync(join(officialDir, 'http', 'technologies.yaml'), 'id: tech-detect\n');
    expect(resolveTemplateArg('http/technologies')).toBe(join(officialDir, 'http', 'technologies.yaml'));
  });

  it('meneruskan path absolut dan ID yang tidak ada', () => {
    expect(resolveTemplateArg('/tmp/kustom.yaml')).toBe('/tmp/kustom.yaml');
    expect(resolveTemplateArg('http/tidak-ada')).toBe('http/tidak-ada');
  });

  it('campuran daftar: bawaan dipetakan, sisanya diteruskan', () => {
    expect(resolveTemplateArg('http/technologies,http/lain')).toBe(
      `${join(fixtureDir, 'http', 'technologies.yaml')},http/lain`,
    );
  });
});

describe('runNuclei memakai template bawaan', () => {
  it('argumen -t berisi path file template yang dipetakan', async () => {
    let captured: string[] = [];
    const execFn = async (_file: string, args: string[]) => {
      captured = args;
      return { stdout: '', stderr: '' };
    };
    await runNuclei({ targetUrl: 'http://127.0.0.1:18080/' }, execFn);
    const tIndex = captured.indexOf('-t');
    expect(tIndex).toBeGreaterThan(-1);
    expect(captured[tIndex + 1]).toBe(join(fixtureDir, 'http', 'technologies.yaml'));
  });
});
