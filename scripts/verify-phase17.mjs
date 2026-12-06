/**
 * Verifikasi Fase 17 — paket rilis (installer).
 *
 * - electron-builder terpasang (versi dari node_modules).
 * - electron-builder.yml + skrip dist valid (struktural).
 * - Hasil build Linux ada di release/: BountySwarm-0.1.0.AppImage (+ .deb)
 *   — dihasilkan oleh `npm run dist`; skrip ini TIDAK membangun sendiri.
 * - Ikon PNG 512x512.
 * - Di Windows (win32) yang diperiksa adalah installer NSIS (.exe) dari
 *   `npm run dist:win`, bukan AppImage/.deb Linux — folder release/ tidak
 *   masuk git, jadi clone Windows tidak punya artefak Linux.
 *
 * Catatan jujur: target Windows (NSIS) dan macOS (DMG) hanya bisa
 * dibangun di OS masing-masing — konfigurasi ada, build-nya tidak
 * diuji di sandbox Linux ini.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { platform } from 'node:os';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const builderPkg = JSON.parse(readFileSync(new URL('../node_modules/electron-builder/package.json', import.meta.url), 'utf-8'));
check('electron-builder terpasang (v26+)', builderPkg.version.startsWith('26.'), `v${builderPkg.version}`);

const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf-8');
check('konfigurasi: appId + output release + AppImage/deb/nsis/dmg', yml.includes('id.mybooam.bountyswarm') && yml.includes('output: release') && yml.includes('AppImage') && yml.includes('deb') && yml.includes('nsis') && yml.includes('dmg'));

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
check('skrip: dist / dist:win / dist:mac', pkg.scripts.dist?.includes('electron-builder --linux') && pkg.scripts['dist:win']?.includes('--win') && pkg.scripts['dist:mac']?.includes('--mac'));

const icon = readFileSync(new URL('../build/icon.png', import.meta.url));
check('ikon: PNG 512x512', icon.readUInt32BE(16) === 512 && icon.readUInt32BE(20) === 512);

const releaseDir = new URL('../release/', import.meta.url);
const files = existsSync(releaseDir) ? readdirSync(releaseDir) : [];
if (platform() === 'win32') {
  const exe = files.find((f) => f.endsWith('.exe'));
  check('hasil build: installer NSIS (.exe) ada di release/', !!exe, exe ?? 'tidak ada — jalankan `npm run dist:win` dulu');
  if (exe) {
    const size = statSync(join(fileURLToPath(releaseDir), exe)).size;
    check('hasil build: installer tidak kosong (>50 MB, berisi Electron)', size > 50 * 1024 * 1024, `${(size / 1024 / 1024).toFixed(1)} MB`);
  }
} else {
  const appImage = files.find((f) => f.endsWith('.AppImage'));
  const deb = files.find((f) => f.endsWith('.deb'));
  check('hasil build: AppImage ada di release/', !!appImage, appImage ?? 'tidak ada');
  check('hasil build: .deb ada di release/', !!deb, deb ?? 'tidak ada');
  if (appImage) {
    const size = statSync(join(releaseDir.pathname, appImage)).size;
    check('hasil build: AppImage tidak kosong (>50 MB, berisi Electron)', size > 50 * 1024 * 1024, `${(size / 1024 / 1024).toFixed(1)} MB`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 17 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 17 LULUS.');
