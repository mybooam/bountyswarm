/**
 * Verifikasi perbaikan kompilasi Tauri T9 — 8 error pertama app crate
 * dari `npm run tauri:dev` di Windows (2026-12-07, kompilasi pertama
 * `bountyswarm-tauri` di mana pun; core ter-compile dengan 1 warning,
 * app crate gagal dengan 8 error):
 *
 * 1. Warning — `crates/core/src/mcp/server.rs:450`: match
 *    `tiny_http::ListenAddr::IP(socket)` + arm `_` tidak pernah
 *    tercapai di Windows (varian `Unix` hanya ada di cfg(unix)).
 *    Perbaikan: pakai `addr.to_ip()` (API publik tiny_http 0.12) —
 *    `Some(socket) => socket.port()`, `None` → error "alamat listen
 *    bukan IP". Menghapus arm `_` saja SALAH: di Linux/macOS varian
 *    `Unix` ADA, match-nya jadi tidak exhaustive.
 * 2. E0432 ×2 — `AgentId` tidak ada di `bountyswarm_core::agents`
 *    (ia didefinisikan di `agents/team.rs`, dan kode core sendiri
 *    memakai `crate::agents::team::AgentId`). Perbaikan: kedua import
 *    app crate diubah ke path `agents::team::AgentId` — tanpa
 *    re-export baru di `agents/mod.rs`.
 * 3. E0432 — `use chrono::Local` di `files_cmds.rs` tapi chrono bukan
 *    dependensi app crate. Perbaikan: `chrono = "0.4"` di
 *    `src-tauri/Cargo.toml` (versi SAMA dengan core, fitur default
 *    supaya `Local` tersedia) + Cargo.lock diperbarui.
 * 4. E0308 ×3 — `notify_scan_completed` mengharapkan `&[SlimFinding]`
 *    tapi ketiga call site mem-passing `&result.analysis.findings`
 *    (`Vec<Finding>`). Body hanya butuh `.severity` + `.len()`.
 *    Perbaikan: signature menjadi `&[Finding]` (satu tempat).
 * 5. E0277 — `check_for_updates` async dengan input `State` (referensi)
 *    harus mengembalikan `Result`. Perbaikan:
 *    `Result<UpdateState, CommandError>` + semua return dibungkus
 *    `Ok(...)` (4 titik). Bentuk wire ke bridge tidak berubah
 *    (Tauri men-serialize `T` dari `Ok(T)`).
 * 6. E0599 — `window.focus()` tidak ada di `WebviewWindow` Tauri 2.
 *    Perbaikan: `window.set_focus()`.
 *
 * Gelombang kedua (ditemukan saat re-run `tauri:dev` setelah 8 error
 * pertama diperbaiki — borrowck baru berjalan setelah import ter-resolve):
 * 7. E0382 ×2 — borrow of moved value di `pipeline_cmds.rs`:
 *    `text` (String) dipindah ke closure `spawn_blocking` lalu dipakai
 *    lagi di audit (baris 161); `state` (Arc) dipindah ke closure lalu
 *    dipakai lagi di `notify_scan_completed` (baris 225). Perbaikan:
 *    clone untuk closure (`planned_text = text.clone()`,
 *    `state2 = Arc::clone(&state)`), nilai asli tetap untuk pemakaian
 *    sesudahnya. Persis saran compiler.
 *
 * Gelombang ketiga (re-run berikut — borrowck berjalan lapis demi lapis
 * karena tiap perbaikan membuka pemeriksaan fungsi berikutnya):
 * 8. E0505 — cannot move out of `handle` di `main.rs:56`:
 *    `handle.notification()` meminjam handle, sedangkan closure
 *    `on_action` memindahkan handle yang sama ke dalamnya. Perbaikan:
 *    `handle.clone().notification().on_action(...)` (persis saran
 *    compiler; AppHandle berbasis Arc, clone murah).
 *
 * Batasan jujur (seperti T1–T8): app crate TIDAK BISA di-`cargo check`
 * di sandbox (gdk-sys). Script ini memeriksa perbaikan secara
 * struktural + gate yang BISA jalan di sandbox; pembuktian nyata
 * adalah user me-re-run `npm run tauri:dev` di Windows.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const coreSrc = join(root, 'src-tauri', 'crates', 'core', 'src');
const appSrc = join(root, 'src-tauri', 'src');

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function read(p) {
  return readFileSync(p, 'utf-8');
}

/// Kode sumber tanpa modul test (`#[cfg(test)]` sampai akhir file).
function noTests(p) {
  const text = read(p);
  const idx = text.indexOf('#[cfg(test)]');
  return idx === -1 ? text : text.slice(0, idx);
}

// --- 1. Warning: port MCP via to_ip() (bukan match + arm _ mati) ---
const serverRs = noTests(join(coreSrc, 'mcp', 'server.rs'));
check('1 server: port via addr.to_ip() + Some(socket) => socket.port()',
  serverRs.includes('addr.to_ip()') && serverRs.includes('Some(socket) => socket.port()'));
check('1 server: TIDAK ADA lagi match ListenAddr::IP + arm _ yang tidak tercapai',
  !serverRs.includes('ListenAddr::IP(socket) => socket.port()'));

// --- 2. E0432: AgentId lewat path team:: (konvensi T4 di core) ---
const approvalRs = noTests(join(appSrc, 'commands', 'approval.rs'));
const pipeCmds = read(join(appSrc, 'commands', 'pipeline_cmds.rs'));
check('2 AgentId: approval.rs impor bountyswarm_core::agents::team::AgentId',
  approvalRs.includes('use bountyswarm_core::agents::team::AgentId;')
  && !approvalRs.includes('agents::{AgentId'));
check('2 AgentId: pipeline_cmds.rs impor bountyswarm_core::agents::team::AgentId',
  pipeCmds.includes('use bountyswarm_core::agents::team::AgentId;')
  && !pipeCmds.includes('agents::{AgentId'));
check('2 AgentId: TIDAK ADA re-export baru di agents/mod.rs (perbaikan di sisi pemakai)',
  !read(join(coreSrc, 'agents', 'mod.rs')).includes('pub use team::AgentId'));

// --- 3. E0432: chrono sebagai dependensi app crate ---
const cargoToml = read(join(root, 'src-tauri', 'Cargo.toml'));
check('3 chrono: app Cargo.toml memakai chrono = "0.4"',
  cargoToml.includes('chrono = "0.4"'));
check('3 chrono: core Cargo.toml tetap chrono = "0.4" (paritas versi)',
  read(join(root, 'src-tauri', 'crates', 'core', 'Cargo.toml')).includes('chrono = "0.4"'));
const cargoLock = read(join(root, 'src-tauri', 'Cargo.lock'));
const tauriPkgBlock = cargoLock.split('[[package]]').find((b) => b.includes('name = "bountyswarm-tauri"')) ?? '';
check('3 chrono: Cargo.lock — bountyswarm-tauri bergantung pada chrono',
  tauriPkgBlock.includes('"chrono"'));
check('3 chrono: files_cmds.rs tetap memakai Local::now() (tidak diubah)',
  read(join(appSrc, 'commands', 'files_cmds.rs')).includes('csv_filename(Local::now())'));

// --- 4. E0308: notify_scan_completed memakai &[Finding] ---
const notifRs = noTests(join(appSrc, 'commands', 'notifications.rs'));
check('4 notif: signature notify_scan_completed(findings: &[Finding]) + top_severity(&[Finding])',
  notifRs.includes('findings: &[Finding],') && notifRs.includes('fn top_severity(findings: &[Finding])')
  && notifRs.includes('use bountyswarm_core::agents::Finding;'));
check('4 notif: TIDAK ADA lagi SlimFinding di notifications.rs',
  !notifRs.includes('SlimFinding'));
const storeCmds = read(join(appSrc, 'commands', 'stores_cmds.rs'));
check('4 notif: ketiga call site tetap mem-passing &result.analysis.findings (Vec<Finding>)',
  (pipeCmds.match(/&result\.analysis\.findings/g) ?? []).length === 1
  && (storeCmds.match(/&result\.analysis\.findings/g) ?? []).length === 2);

// --- 5. E0277: check_for_updates mengembalikan Result ---
const updateCmds = noTests(join(appSrc, 'commands', 'update_cmds.rs'));
const fnStart = updateCmds.indexOf('pub async fn check_for_updates');
const fnEnd = updateCmds.indexOf('pub async fn download_update', fnStart);
const fnText = updateCmds.slice(fnStart, fnEnd);
check('5 update: check_for_updates -> Result<UpdateState, CommandError>',
  fnText.includes('Result<UpdateState, CommandError>')
  && !fnText.includes('-> UpdateState {'));
check('5 update: semua 4 return dibungkus Ok(set_update_state(...))',
  (fnText.match(/Ok\(set_update_state/g) ?? []).length === 4,
  `${(fnText.match(/Ok\(set_update_state/g) ?? []).length} titik Ok(set_update_state`);

// --- 6. E0599: set_focus() (bukan focus()) ---
const mainRs = read(join(appSrc, 'main.rs'));
check('6 main: klik notifikasi pakai window.set_focus() (bukan window.focus())',
  mainRs.includes('window.set_focus()') && !mainRs.includes('window.focus()'));

// --- 7. Skrip npm verify:tauri-t9fix ---
const pkg = JSON.parse(read(join(root, 'package.json')));
check('7 package.json: skrip verify:tauri-t9fix ada',
  pkg.scripts?.['verify:tauri-t9fix'] === 'node scripts/verify-tauri-t9fix.mjs');

// --- 8. cargo metadata: chrono ter-resolve untuk app crate ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let metaOut = '';
try {
  // JSON metadata penuh ~3 MB — maxBuffer default execSync (1 MB)
  // tidak cukup dan akan melempar.
  metaOut = execSync('cargo metadata --format-version 1', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv, maxBuffer: 16 * 1024 * 1024 });
} catch (e) {
  metaOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
let metaOk = false;
let chronoVersion = null;
try {
  const meta = JSON.parse(metaOut);
  const app = meta.packages.find((p) => p.name === 'bountyswarm-tauri');
  metaOk = !!app && app.dependencies.some((d) => d.name === 'chrono');
  chronoVersion = meta.packages.find((p) => p.name === 'chrono')?.version ?? null;
} catch { metaOk = false; }
check('8 cargo: metadata resolve — app crate bergantung chrono (0.4.x)',
  metaOk && chronoVersion?.startsWith('0.4.'), chronoVersion ?? 'tidak ter-resolve');

// --- 9. cargo test core hijau ≥ 337 + 0 warning ---
let cargoOut = '';
try {
  cargoOut = execSync('cargo test -p bountyswarm-core 2>&1', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('9 cargo: core test hijau ≥ 337', cargoOut.includes('test result: ok') && coreCount >= 337, `${coreCount} test lulus`);
check('9 cargo: TIDAK ada warning Rust (warning unreachable pattern hilang)', !/generated \d+ warning/.test(cargoOut), coreCount ? '' : 'cargo gagal jalan');

// --- 10. rustfmt: 5 file app crate bersih; server.rs tanpa diff BARU ---
const fmtFiles = [
  'src/commands/approval.rs', 'src/commands/notifications.rs',
  'src/commands/pipeline_cmds.rs', 'src/commands/update_cmds.rs', 'src/main.rs',
];
let fmtOut = '';
try {
  fmtOut = execSync(
    `${join(homedir(), '.cargo', 'bin', 'rustfmt')} --edition 2021 --check ${fmtFiles.map((f) => join(root, 'src-tauri', f)).join(' ')} 2>&1`,
    { encoding: 'utf-8', cwd: root },
  );
} catch (e) {
  fmtOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
check('10 rustfmt: bersih untuk 5 file app crate yang diubah T9fix', fmtOut.trim() === '', fmtOut.slice(0, 300));
function rustfmtDiffCount(filePath) {
  try {
    execSync(
      `${join(homedir(), '.cargo', 'bin', 'rustfmt')} --edition 2021 --check ${filePath} 2>&1`,
      { encoding: 'utf-8', cwd: root },
    );
    return 0;
  } catch (e) {
    const out = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
    return (out.match(/Diff in/g) ?? []).length;
  }
}
const headServerPath = join(tmpdir(), 'bountyswarm-server-head.rs');
writeFileSync(headServerPath, execSync('git show HEAD:src-tauri/crates/core/src/mcp/server.rs', { encoding: 'utf-8', cwd: root }));
const headDiffs = rustfmtDiffCount(headServerPath);
const nowDiffs = rustfmtDiffCount(join(root, 'src-tauri', 'crates', 'core', 'src', 'mcp', 'server.rs'));
check('10 rustfmt: server.rs TIDAK menambah diff baru (drift lama sejak HEAD, bukan dari perbaikan ini)',
  nowDiffs === headDiffs, `HEAD ${headDiffs} diff, sekarang ${nowDiffs} diff`);

// --- 11. Git: hanya file T9fix; electron/ + App.tsx + catatan desain utuh ---
const allowedPaths = [
  'src-tauri/', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs',
  'scripts/verify-tauri-t9fix.mjs', 'package.json',
];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPaths.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T9fix yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ yang berubah', !changedPaths.some((p) => p.startsWith('electron/')), changedPaths.filter((p) => p.startsWith('electron/')).join(', '));
check('git: App.tsx TIDAK berubah', !changedPaths.includes('src/ui/App.tsx'), changedPaths.filter((p) => p === 'src/ui/App.tsx').join(', '));
check('git: catatan desain TIDAK berubah', !changedPaths.includes('docs/ui-ux-redesign-note.md'), changedPaths.filter((p) => p === 'docs/ui-ux-redesign-note.md').join(', '));

// --- 12. E0382: clone untuk closure spawn_blocking (gelombang kedua) ---
check('12 borrow: execute_command meng-clone text untuk closure planner (planned_text)',
  pipeCmds.includes('let planned_text = text.clone();')
  && pipeCmds.includes('run_planner_task(&planned_text, &llm)')
  && !pipeCmds.includes('run_planner_task(&text, &llm)'));
check('12 borrow: run_full_scan meng-clone Arc state untuk closure (state2)',
  pipeCmds.includes('let state2 = Arc::clone(&state);')
  && pipeCmds.includes('run_full_scan_blocking(&app2, &state2,')
  && pipeCmds.includes('notify_scan_completed(\n        &app,\n        &state,'));

// --- 13. E0505: notification() pada clone handle (gelombang ketiga) ---
check('13 borrow: klik notifikasi memakai handle.clone().notification().on_action',
  mainRs.includes('handle.clone().notification().on_action(move |_|')
  && !mainRs.includes('let _ = handle.notification().on_action'));
check('13 borrow: closure on_action tetap memakai handle asli + set_focus()',
  mainRs.includes('handle.get_webview_window("main")') && mainRs.includes('window.set_focus()'));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T9fix GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T9fix LULUS.');
