/**
 * Verifikasi Fase T1 — scaffold Tauri (di samping Electron).
 *
 * - Struktur src-tauri lengkap + tauri.conf.json valid dan field kunci benar.
 * - Cargo.toml mendeklarasikan tauri 2.x + Cargo.lock sudah me-resolve tauri 2.x.
 * - src/main.rs memuat command smoke `tauri_smoke`.
 * - package.json punya skrip tauri:dev / tauri:build + @tauri-apps/cli 2.x.
 * - File Electron tidak berubah: `git status --porcelain` hanya boleh
 *   menunjukkan src-tauri/, package.json, package-lock.json,
 *   scripts/verify-tauri-t1.mjs, dan README.md — sejak T2, daftar
 *   ini diperluas dengan scripts/verify-tauri-t2.mjs (file migrasi
 *   Tauri lain tetap diizinkan; electron/ dan src/ tidak).
 *
 * Catatan jujur: skrip ini TIDAK membuktikan Tauri bisa di-build penuh —
 * `cargo check` adalah gate terpisah (Gate A) dan butuh system deps Linux
 * (gtk+-3.0, webkit2gtk-4.1) yang mungkin belum ada di sandbox.
 */
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf-8');

// --- 1. Struktur src-tauri ---
const requiredFiles = [
  'src-tauri/Cargo.toml',
  'src-tauri/build.rs',
  'src-tauri/src/main.rs',
  'src-tauri/tauri.conf.json',
  'src-tauri/icons/icon.png',
  'src-tauri/icons/32x32.png',
  'src-tauri/icons/128x128.png',
  'src-tauri/icons/128x128@2x.png',
  'src-tauri/icons/icon.ico',
];
for (const f of requiredFiles) {
  check(`struktur: ${f} ada`, existsSync(new URL(f, root)));
}

// --- 2. tauri.conf.json valid + field kunci ---
let conf = null;
try {
  conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  check('konfigurasi: tauri.conf.json JSON valid', true);
} catch {
  check('konfigurasi: tauri.conf.json JSON valid', false, 'gagal parse');
}
if (conf) {
  check('konfigurasi: identifier id.mybooam.bountyswarm', conf.identifier === 'id.mybooam.bountyswarm', conf.identifier ?? '-');
  check('konfigurasi: productName BountySwarm', conf.productName === 'BountySwarm', conf.productName ?? '-');
  check('konfigurasi: frontendDist ../dist-renderer', conf.build?.frontendDist === '../dist-renderer', conf.build?.frontendDist ?? '-');
  check('konfigurasi: devUrl http://localhost:5173', conf.build?.devUrl === 'http://localhost:5173', conf.build?.devUrl ?? '-');
  const win = conf.app?.windows?.[0];
  check(
    'konfigurasi: jendela 1200x800 min 800x600 judul BountySwarm',
    win?.title === 'BountySwarm' && win?.width === 1200 && win?.height === 800 && win?.minWidth === 800 && win?.minHeight === 600,
    win ? `${win.width}x${win.height} min ${win.minWidth}x${win.minHeight} "${win.title}"` : 'tidak ada windows[0]',
  );
  check('konfigurasi: category Utility', conf.bundle?.category === 'Utility', conf.bundle?.category ?? '-');
  check('konfigurasi: versi 0.1.0', conf.version === '0.1.0', conf.version ?? '-');
}

// --- 3. Cargo.toml + Cargo.lock ---
const cargoToml = read('src-tauri/Cargo.toml');
check('cargo: package bountyswarm-tauri', cargoToml.includes('name = "bountyswarm-tauri"'));
check('cargo: edition 2021', cargoToml.includes('edition = "2021"'));
check('cargo: tauri 2.x dideklarasikan', /tauri\s*=\s*\{\s*version\s*=\s*"2"/.test(cargoToml));
check('cargo: tauri-build sebagai build-dependency', cargoToml.includes('[build-dependencies]') && /tauri-build\s*=\s*\{\s*version\s*=\s*"2"/.test(cargoToml));
check('cargo: build.rs memanggil tauri_build::build()', read('src-tauri/build.rs').includes('tauri_build::build()'));
let lockedTauri = null;
if (existsSync(new URL('src-tauri/Cargo.lock', root))) {
  const lock = read('src-tauri/Cargo.lock');
  const m = lock.match(/name = "tauri"\nversion = "([^"]+)"/);
  lockedTauri = m?.[1] ?? null;
}
check('cargo: Cargo.lock me-resolve tauri 2.x', lockedTauri !== null && lockedTauri.startsWith('2.'), lockedTauri ? `tauri ${lockedTauri}` : 'Cargo.lock tidak ada / tauri tidak ter-resolve');

// --- 4. main.rs: command smoke ---
const mainRs = read('src-tauri/src/main.rs');
check('rust: #[tauri::command] tauri_smoke ada', mainRs.includes('#[tauri::command]') && mainRs.includes('fn tauri_smoke()'));
check('rust: tauri_smoke mengembalikan "ok"', mainRs.includes('"ok"'));
check('rust: invoke_handler mendaftarkan tauri_smoke + Builder', mainRs.includes('tauri::generate_handler!') && mainRs.includes('tauri_smoke') && mainRs.includes('tauri::Builder::default()'));

// --- 5. package.json: skrip + CLI ---
const pkg = JSON.parse(read('package.json'));
check('npm: skrip tauri:dev ada', pkg.scripts?.['tauri:dev'] === 'tauri dev', pkg.scripts?.['tauri:dev'] ?? '-');
check('npm: skrip tauri:build ada', pkg.scripts?.['tauri:build'] === 'tauri build', pkg.scripts?.['tauri:build'] ?? '-');
const cliVersion = pkg.devDependencies?.['@tauri-apps/cli'] ?? null;
check('npm: @tauri-apps/cli 2.x sebagai devDependency', cliVersion !== null && cliVersion.includes('2.'), cliVersion ?? '-');
check('npm: skrip Electron tidak berubah', pkg.scripts?.dev?.includes('concurrently') && pkg.scripts?.dist?.includes('electron-builder --linux') && pkg.scripts?.['dist:win']?.includes('--win'));

// --- 6. Electron tidak berubah ---
const allowedPrefixes = ['src-tauri/', 'src/tauri/', 'package.json', 'package-lock.json', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs', 'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'src/ui/App.tsx', 'src/i18n/strings.ts', 'tests/tauri-bridge.test.ts', 'tsconfig.json', 'README.md'];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: new URL('../', import.meta.url).pathname });
} catch {
  check('git: status bisa dibaca', false);
}
const changedPaths = porcelain
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => l.replace(/^(M|A|D|R|C|U|\?\?)\s+/, '').replace(/.* -> /, ''));
const outside = changedPaths.filter((p) => !allowedPrefixes.some((a) => p === a || p.startsWith(a)));
check('git: hanya file migrasi Tauri yang berubah', outside.length === 0, outside.length > 0 ? `di luar migrasi: ${outside.join(', ')}` : `${changedPaths.length} path berubah (semua migrasi Tauri)`);
const electronTouched = changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !p.startsWith('src/tauri/') && p !== 'src/ui/App.tsx' && p !== 'src/i18n/strings.ts'));
check('git: tidak ada file electron/ atau src/ (kecuali src/tauri/ + App.tsx/strings.ts T7) yang berubah', electronTouched.length === 0, electronTouched.join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T1 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T1 LULUS.');
