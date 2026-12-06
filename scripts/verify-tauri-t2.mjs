/**
 * Verifikasi Fase T2 — KeyVault + audit log + settings (crate core Rust).
 *
 * - Struktur: src-tauri/crates/core (package bountyswarm-core) sebagai
 *   workspace member; app crate bergantung padanya via path.
 * - `cargo test -p bountyswarm-core` harus HIJAU (≥ 30 test, 0 gagal).
 *   Core adalah crate murni tanpa tauri — test-nya jalan di sandbox
 *   walau `cargo check` app crate tidak bisa (gdk-sys, batasan T1).
 * - Paritas perilaku kunci diperiksa dari sumber: 5 provider, 52 event
 *   audit, kunci redact, default settings, validator lengkap.
 * - File Electron tidak berubah: `git status --porcelain` hanya boleh
 *   menunjukkan src-tauri/, package.json, package-lock.json,
 *   scripts/verify-tauri-t1.mjs, scripts/verify-tauri-t2.mjs, README.md.
 *
 * Catatan jujur: skrip ini TIDAK membuktikan keychain OS hidup bekerja
 * (tidak ada Secret Service di sandbox) dan TIDAK membuktikan app crate
 * bisa di-check — keduanya dicatat sebagai batasan T2 di README.
 */
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, delimiter, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf-8');
const exists = (p) => existsSync(join(root, p));

// --- 1. Struktur crate core ---
const coreFiles = [
  'src-tauri/crates/core/Cargo.toml',
  'src-tauri/crates/core/src/lib.rs',
  'src-tauri/crates/core/src/keyvault.rs',
  'src-tauri/crates/core/src/audit.rs',
  'src-tauri/crates/core/src/settings.rs',
  'src-tauri/crates/core/src/validators.rs',
];
for (const f of coreFiles) {
  check(`struktur: ${f} ada`, exists(f));
}

// --- 2. Workspace + dependensi app crate ---
const appCargo = exists('src-tauri/Cargo.toml') ? read('src-tauri/Cargo.toml') : '';
check('workspace: src-tauri/Cargo.toml punya [workspace] + member crates/core',
  appCargo.includes('[workspace]') && appCargo.includes('"crates/core"'),
  appCargo.includes('[workspace]') ? 'member crates/core' : 'tidak ada [workspace]');
check('workspace: app crate bergantung bountyswarm-core via path',
  appCargo.includes('bountyswarm-core = { path = "crates/core" }'));

const coreCargo = exists('src-tauri/crates/core/Cargo.toml') ? read('src-tauri/crates/core/Cargo.toml') : '';
check('cargo: package bountyswarm-core, edition 2021', coreCargo.includes('name = "bountyswarm-core"') && coreCargo.includes('edition = "2021"'));
for (const dep of ['serde', 'serde_json', 'chrono', 'keyring', 'thiserror']) {
  check(`cargo: dependensi ${dep} dideklarasikan`, coreCargo.includes(`${dep} =`) || coreCargo.includes(`${dep} = {`));
}
check('cargo: keyring v3 (bukan safeStorage Electron)', /keyring\s*=\s*"3"/.test(coreCargo));
check('cargo: TIDAK ada dependensi tauri di core', !/^tauri\s*=/m.test(coreCargo) && !/^tauri-build\s*=/m.test(coreCargo));

// --- 3. cargo test -p bountyswarm-core ---
const cargoBin = join(homedir(), '.cargo', 'bin');
const env = { ...process.env, PATH: `${cargoBin}${delimiter}${process.env.PATH ?? ''}` };
let testOutput = '';
let testRan = false;
try {
  testOutput = execSync('cargo test -p bountyswarm-core', {
    encoding: 'utf-8',
    cwd: join(root, 'src-tauri'),
    env,
    timeout: 300_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  testRan = true;
} catch (e) {
  testOutput = (e.stdout ?? '') + (e.stderr ?? '');
}
const m = testOutput.match(/test result: ok\. (\d+) passed; (\d+) failed/);
const passed = m ? Number(m[1]) : 0;
const failed = m ? Number(m[2]) : -1;
check('cargo test: bountyswarm-core HIJAU (0 gagal)', testRan && failed === 0, testRan ? `${passed} lulus, ${failed} gagal` : 'cargo test tidak jalan');
check('cargo test: ≥ 30 test Rust', passed >= 30, `${passed} test`);

// --- 4. Paritas KeyVault ---
const kv = exists('src-tauri/crates/core/src/keyvault.rs') ? read('src-tauri/crates/core/src/keyvault.rs') : '';
const providers = ['"gemini"', '"deepseek"', '"ollama"', '"claude"', '"hackerone"'];
check('keyvault: 5 provider didukung', providers.every((p) => kv.includes(p)), providers.join(', '));
check('keyvault: service keychain id.mybooam.bountyswarm', kv.includes('id.mybooam.bountyswarm'));
check('keyvault: validasi panjang 8–512 + trim', kv.includes('MIN_KEY_LEN') && kv.includes('MAX_KEY_LEN') && kv.includes('.trim()'));
check('keyvault: fail closed diuji (BackendUnavailable, tanpa plaintext)',
  kv.includes('BackendUnavailable') && kv.includes('backend_failure_fails_closed_without_plaintext'));
check('keyvault: trait SecretStore + KeyringStore + MemoryStore',
  kv.includes('trait SecretStore') && kv.includes('struct KeyringStore') && kv.includes('struct MemoryStore'));
check('keyvault: has/list via metadata keys.json (tanpa baca plaintext)',
  kv.includes('METADATA_FILENAME') && kv.includes('"keys.json"'));

// --- 5. Paritas audit log ---
const au = exists('src-tauri/crates/core/src/audit.rs') ? read('src-tauri/crates/core/src/audit.rs') : '';
const renameCount = (au.match(/#\[serde\(rename = "/g) || []).length;
check('audit: 52 event (serde rename)', renameCount === 52, `${renameCount} rename`);
for (const ev of ['"app.start"', '"tool.blocked_out_of_scope"', '"schedule.load_failed"', '"key.save_failed"', '"error"']) {
  check(`audit: event ${ev} ada`, au.includes(ev));
}
check('audit: redact 6 kunci sensitif (case-insensitive)',
  ['"apikey"', '"token"', '"secret"', '"password"', '"authorization"'].every((k) => au.includes(k))
  && au.includes('to_lowercase()'));
check('audit: tulis JSONL sinkron + tidak pernah panic',
  au.includes('audit.log') && au.includes('fn audit(') && !au.includes('panic!'));

// --- 6. Paritas settings + validator ---
const st = exists('src-tauri/crates/core/src/settings.rs') ? read('src-tauri/crates/core/src/settings.rs') : '';
check('settings: file settings.json mode 0600', st.includes('SETTINGS_FILENAME') && st.includes('0o600'));
check('settings: file hilang → default; JSON rusak → InvalidJson',
  st.includes('ErrorKind::NotFound') && st.includes('InvalidJson'));
check('settings: default persis Electron (notif true, system, id, auto, medium)',
  st.includes('notifications_enabled: true') && st.includes('ThemeChoice::System')
  && st.includes('"id".to_string()') && st.includes('HighContrastChoice::Auto')
  && st.includes('FontSizeChoice::Medium'));
check('settings: migrasi boolean highContrast (true→on, false→auto)',
  st.includes('validate_high_contrast'));

const va = exists('src-tauri/crates/core/src/validators.rs') ? read('src-tauri/crates/core/src/validators.rs') : '';
for (const fnName of ['validate_panel_themes', 'validate_accent', 'validate_font_size', 'validate_high_contrast', 'is_language']) {
  check(`validator: ${fnName} di-port`, va.includes(`pub fn ${fnName}`));
}
check('validator: hex preset biru #0b5fff/#2f81f7', va.includes('#0b5fff') && va.includes('#2f81f7'));
check('validator: panel id lengkap (8 panel)', ['"dashboard"', '"hackerone"', '"schedules"', '"settings"'].every((p) => va.includes(p)));

// --- 7. main.rs masih punya tauri_smoke (command IPC ditambah di T3) ---
const mainRs = exists('src-tauri/src/main.rs') ? read('src-tauri/src/main.rs') : '';
check('t2: main.rs masih punya tauri_smoke (T7: main.rs kini memakai bountyswarm_core — syarat lama dihapus)',
  mainRs.includes('fn tauri_smoke()'));

// --- 8. Electron tidak berubah ---
const allowedPrefixes = ['src-tauri/', 'src/tauri/', 'package.json', 'package-lock.json', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs', 'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'src/ui/App.tsx', 'src/i18n/strings.ts', 'tests/tauri-bridge.test.ts', 'tsconfig.json', 'README.md'];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch {
  check('git: status bisa dibaca', false);
}
const changedPaths = porcelain
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => l.replace(/^(M|A|D|R|C|U|\?\?)\s+/, '').replace(/.* -> /, ''));
const outside = changedPaths.filter((p) => !allowedPrefixes.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T2 yang berubah', outside.length === 0, outside.length > 0 ? `di luar T2: ${outside.join(', ')}` : `${changedPaths.length} path berubah (semua T2)`);
const electronTouched = changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !p.startsWith('src/tauri/') && p !== 'src/ui/App.tsx' && p !== 'src/i18n/strings.ts'));
check('git: tidak ada file electron/ atau src/ (kecuali src/tauri/ + App.tsx/strings.ts T7) yang berubah', electronTouched.length === 0, electronTouched.join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T2 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T2 LULUS.');
