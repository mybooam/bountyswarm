/**
 * Verifikasi Tauri T3 — wiring IPC settings + KeyVault.
 *
 * - Command Rust di src-tauri/src/commands/ (thin wrapper di atas
 *   bountyswarm-core — tanpa duplikasi logika) + terdaftar di
 *   generate_handler! di main.rs.
 * - Bridge frontend src/tauri/bridge.ts: delegasi ke window.bountyAPI
 *   bila ada (Electron), bila tidak invoke() command Rust dengan nama
 *   command + nama argumen yang SAMA PERSIS.
 * - `cargo test -p bountyswarm-core` tetap hijau (≥ 47 test: 44 T2 + 3
 *   probe encryption_available T3) + test bridge Vitest ≥ 8.
 * - App.tsx TIDAK disentuh di T3; file Electron tidak berubah.
 *
 * Catatan jujur: skrip ini TIDAK membuktikan command Rust ter-compile
 * atau jalan end-to-end — app crate tidak bisa di-`cargo check` di
 * sandbox (gdk-sys, batasan T1). Pembuktian hidup butuh run Tauri
 * sungguhan di mesin Bos (Windows).
 */
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, delimiter } from 'node:path';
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

// --- 1. Struktur command Rust ---
const commandFiles = [
  'src-tauri/src/commands/mod.rs',
  'src-tauri/src/commands/settings.rs',
  'src-tauri/src/commands/keyvault.rs',
];
for (const f of commandFiles) {
  check(`struktur: ${f} ada`, exists(f));
}
const modRs = exists('src-tauri/src/commands/mod.rs') ? read('src-tauri/src/commands/mod.rs') : '';
const settingsRs = exists('src-tauri/src/commands/settings.rs') ? read('src-tauri/src/commands/settings.rs') : '';
const keyvaultRs = exists('src-tauri/src/commands/keyvault.rs') ? read('src-tauri/src/commands/keyvault.rs') : '';
const mainRs = exists('src-tauri/src/main.rs') ? read('src-tauri/src/main.rs') : '';

// --- 2. Command terdaftar di main.rs + AppState di-setup ---
check('main.rs: setup menginisialisasi AppState (T7: AppState::new dibungkus Arc, manage memakai state.clone())',
  mainRs.includes('.setup(') && mainRs.includes('AppState::new(') && mainRs.includes('app.manage(') && mainRs.includes('app_data_dir'));
const handler = mainRs.match(/generate_handler!\s*\[([\s\S]*?)\]/);
const registered = handler ? handler[1] : '';
for (const cmd of ['get_settings', 'save_settings', 'save_api_key', 'delete_api_key', 'get_api_key_status']) {
  check(`main.rs: command ${cmd} terdaftar di generate_handler!`, registered.includes(cmd));
}
check('main.rs: tauri_smoke tetap terdaftar', registered.includes('tauri_smoke'));

// --- 3. Lima command Rust ada + thin wrapper di atas core ---
const expectedFns = [
  ['settings.rs', 'get_settings'],
  ['settings.rs', 'save_settings'],
  ['keyvault.rs', 'save_api_key'],
  ['keyvault.rs', 'delete_api_key'],
  ['keyvault.rs', 'get_api_key_status'],
];
for (const [file, fn] of expectedFns) {
  const src = file === 'settings.rs' ? settingsRs : keyvaultRs;
  check(`rust: #[tauri::command] ${fn} di ${file}`,
    src.includes('#[tauri::command]') && src.includes(`pub fn ${fn}(`));
}
check('rust: command memanggil core (KeyVault::with_keyring)', keyvaultRs.includes('KeyVault::with_keyring'));
check('rust: command memanggil core (save_settings)', settingsRs.includes('core_save_settings') || settingsRs.includes('bountyswarm_core::settings::save_settings'));
check('rust: command memakai audit core', settingsRs.includes('AuditEvent::SettingsSaved') && keyvaultRs.includes('AuditEvent::KeySaved'));
check('rust: get_api_key_status memakai probe encryption_available', keyvaultRs.includes('encryption_available('));
check('rust: get_api_key_status TIDAK meng-hardcode true', !keyvaultRs.includes('encryption_available: true'));
check('rust: CommandError {code, message} serializable', modRs.includes('pub struct CommandError') && modRs.includes('pub code: String') && modRs.includes('pub message: String'));
check('rust: kode error memakai nama katalog Electron', keyvaultRs.includes('"provider.unknown"') && keyvaultRs.includes('"apikey.notString"') && settingsRs.includes('"settings.invalidJson"'));

// --- 4. Tidak ada duplikasi logika di app crate ---
const appSrc = modRs + settingsRs + keyvaultRs;
check('rust: tidak ada duplikasi validasi (tanpa keys.enc.json/safeStorage)', !appSrc.includes('keys.enc.json') && !appSrc.includes('safeStorage'));
check('rust: tidak ada fn validate_settings di app crate', !appSrc.includes('fn validate_settings'));

// --- 5. Bridge: nama command + argumen invoke COCOK dengan Rust ---
const bridge = exists('src/tauri/bridge.ts') ? read('src/tauri/bridge.ts') : '';
const invoked = [...bridge.matchAll(/invoke(?:Command)?<[^>]+>\('([a-z_]+)'/g)].map((m) => m[1]);
const rustCmds = expectedFns.map(([, fn]) => fn);
const invokeSet = new Set(invoked);
check('bridge: 5 invoke T3 tetap ada (T7 menambah 14 invoke pipeline/stores — bukan persamaan lagi)',
  rustCmds.every((c) => invokeSet.has(c)), `invoke: ${[...invokeSet].join(', ')}`);
check('bridge: argumen save_api_key = { provider, api_key } (snake_case seperti Rust)',
  bridge.includes("invokeCommand<{ ok: boolean }>('save_api_key', { provider, api_key: apiKey })") && keyvaultRs.includes('api_key: serde_json::Value'));
check('bridge: argumen save_settings = { input } (seperti Rust)',
  bridge.includes("('save_settings', { input: settings })") && settingsRs.includes('input: serde_json::Value'));
check('bridge: argumen delete_api_key = { provider }',
  bridge.includes("('delete_api_key', { provider })") && keyvaultRs.includes('provider: serde_json::Value'));
check('bridge: delegasi ke window.bountyAPI bila ada (Electron)',
  bridge.includes('getBridgeKind') && bridge.includes('bountyAPI') && bridge.includes("getBridgeKind() === 'electron'"));
check('bridge: error invoke diterjemahkan via errorMessage + .code dipertahankan',
  bridge.includes('errorMessage(') && bridge.includes('.code = ce.code'));
check('bridge: 5 fungsi bertanda tangan sama seperti BountyAPI',
  ['export async function getSettings', 'export async function saveSettings', 'export async function saveApiKey', 'export async function deleteApiKey', 'export async function getApiKeyStatus'].every((s) => bridge.includes(s)));

// --- 6. package.json: @tauri-apps/api runtime + skrip verify ---
const pkg = JSON.parse(read('package.json'));
check('npm: @tauri-apps/api 2.x sebagai dependency (runtime, bukan devDependency)',
  typeof pkg.dependencies?.['@tauri-apps/api'] === 'string' && pkg.dependencies['@tauri-apps/api'].includes('2.') && !pkg.devDependencies?.['@tauri-apps/api'],
  pkg.dependencies?.['@tauri-apps/api'] ?? '-');
check('npm: skrip verify:tauri-t3 ada', pkg.scripts?.['verify:tauri-t3']?.includes('verify-tauri-t3.mjs'));

// --- 7. cargo test core tetap hijau (≥ 47 test) ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let cargoOut = '';
try {
  cargoOut = execSync('cargo test -p bountyswarm-core', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('cargo: core test hijau ≥ 47 (44 T2 + 3 probe T3)', cargoOut.includes('test result: ok') && coreCount >= 47, `${coreCount} test lulus`);

// --- 8. Test bridge Vitest ≥ 8 ---
const bridgeTest = exists('tests/tauri-bridge.test.ts') ? read('tests/tauri-bridge.test.ts') : '';
const itCount = (bridgeTest.match(/^\s*it\(/gm) || []).length;
check('test: tests/tauri-bridge.test.ts punya ≥ 8 test', itCount >= 8, `${itCount} test`);

// --- 9. App.tsx tidak disentuh + git hanya file T3 ---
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
check('git: hanya file T3 yang berubah', outside.length === 0, outside.length > 0 ? `di luar T3: ${outside.join(', ')}` : `${changedPaths.length} path berubah (semua T3)`);
const forbidden = changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !p.startsWith('src/tauri/') && p !== 'src/ui/App.tsx' && p !== 'src/i18n/strings.ts'));
check('git: electron/ tidak berubah (T7: App.tsx + strings.ts BOLEH berubah)', forbidden.length === 0, forbidden.join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T3 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T3 LULUS.');
