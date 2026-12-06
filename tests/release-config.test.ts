import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const yml = readFileSync(join(root, 'electron-builder.yml'), 'utf-8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
};

describe('konfigurasi paket rilis', () => {
  it('electron-builder.yml: identitas + output + target', () => {
    expect(yml).toContain('appId: id.mybooam.bountyswarm');
    expect(yml).toContain('productName: BountySwarm');
    expect(yml).toContain('output: release');
    expect(yml).toContain('AppImage');
    expect(yml).toContain('deb');
    expect(yml).toContain('nsis');
    expect(yml).toContain('dmg');
    expect(yml).toContain('icon: build/icon.png');
  });

  it('electron-builder.yml: hanya hasil build yang dikemas', () => {
    expect(yml).toContain('dist-electron/**/*');
    expect(yml).toContain('dist-renderer/**/*');
    expect(yml).toContain('package.json');
    expect(yml).not.toContain('node_modules');
  });

  it('package.json: skrip dist untuk linux/win/mac', () => {
    expect(pkg.scripts.dist).toContain('electron-builder --linux');
    expect(pkg.scripts['dist:win']).toContain('electron-builder --win');
    expect(pkg.scripts['dist:mac']).toContain('electron-builder --mac');
    expect(pkg.scripts.dist).toContain('npm run build');
    // dist Linux memakai TMPDIR di repo karena /tmp sandbox hanya 512 MB.
    expect(pkg.scripts.dist).toContain('TMPDIR');
    // Fase 20 — tidak ada skrip dist yang boleh mengunggah tanpa perintah eksplisit.
    expect(pkg.scripts.dist).toContain('-p never');
    expect(pkg.scripts['dist:win']).toContain('-p never');
    expect(pkg.scripts['dist:mac']).toContain('-p never');
    expect(pkg.scripts['dist:publish']).toContain('-p always');
  });

  it('Fase 20: kanal rilis GitHub + electron-updater terpasang', () => {
    expect(yml).toContain('provider: github');
    expect(yml).toContain('owner: mybooam');
    expect(yml).toContain('repo: bountyswarm');
    expect(pkg.dependencies['electron-updater']).toMatch(/^\^?6\./);
  });

  it('ikon: build/icon.png ada, PNG 512x512', () => {
    const path = join(root, 'build', 'icon.png');
    expect(existsSync(path)).toBe(true);
    const buf = readFileSync(path);
    // Magic bytes PNG + lebar/tinggi dari chunk IHDR (offset 16, big-endian).
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(512);
    expect(buf.readUInt32BE(20)).toBe(512);
  });
});
