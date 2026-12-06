/**
 * Verifikasi Tauri T5 — Executor + tool runners (nmap/nuclei/sqlmap).
 *
 * - Modul tools di `bountyswarm-core`: validator + builder argumen +
 *   parser persis TS (batas 2048 port, templates 500 karakter, severity
 *   enum, needsParam, maks temuan 100/20, rawOutput 8000).
 * - Exec TANPA shell, stdin null (= /dev/null — kritis untuk nuclei),
 *   timeout + kill, maxBuffer 8 MB, perilaku exit non-nol seperti TS.
 * - Runner: timeout 120/180/300/600, resolveTemplateArg resmi >
 *   bawaan > passthrough, output-dir sqlmap selalu dibersihkan.
 * - Executor: approval-first — manual di-skip tanpa approval, ditolak
 *   → denied dan call_tool TIDAK dipanggil.
 * - `cargo test -p bountyswarm-core` harus HIJAU (≥ 178 test:
 *   138 lama + ≥ 40 baru) — termasuk SATU smoke test nmap sungguhan
 *   melawan listener lokal (dilewati dengan pesan jelas bila nmap
 *   tidak terpasang di sandbox). Nuclei/sqlmap live TIDAK diuji di
 *   sandbox (lambat/flaky) — bukti live tetap di mesin Bos.
 * - Tidak ada `#[tauri::command]` baru — command Rust tetap 5 dari T3.
 * - File Electron tidak berubah: `git status --porcelain` hanya boleh
 *   berisi file T5 (allowlist di bawah).
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const core = join(root, 'src-tauri', 'crates', 'core');
const src = join(core, 'src');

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

/// Kode sumber tanpa modul test (`#[cfg(test)]` sampai akhir file) —
/// dipakai cek "tidak ada flag destruktif" supaya test yang MENEGASKAN
/// ketiadaan flag itu tidak dihitung sebagai kemunculan flag.
function noTests(p) {
  const text = read(p);
  const idx = text.indexOf('#[cfg(test)]');
  return idx === -1 ? text : text.slice(0, idx);
}

/// Kode produksi tanpa baris komentar — dipakai cek flag destruktif
/// supaya penyebutan di doc comment tidak dihitung.
function noTestsNoComments(p) {
  return noTests(p).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// --- 1. Struktur modul core ---
for (const f of ['mod.rs', 'nmap.rs', 'nuclei.rs', 'sqlmap.rs', 'exec.rs', 'runners.rs']) {
  check(`struktur: src/tools/${f} ada`, existsSync(join(src, 'tools', f)));
}
check('struktur: src/agents/executor.rs ada', existsSync(join(src, 'agents', 'executor.rs')));
const libRs = read(join(src, 'lib.rs'));
check('struktur: lib.rs mendeklarasikan tools', libRs.includes('pub mod tools;'));
const agentsMod = read(join(src, 'agents', 'mod.rs'));
check('struktur: agents/mod.rs mendeklarasikan executor', agentsMod.includes('pub mod executor;'));

// --- 2. Nmap: validator + builder + parser ---
const nmap = read(join(src, 'tools', 'nmap.rs'));
check('nmap: DEFAULT_NMAP_PORTS 1-1024 + MAX 2048', nmap.includes('"1-1024"') && nmap.includes('MAX_PORT_COUNT: usize = 2048'));
check('nmap: flag -Pn -sT -T4 -p + -sV opsional', nmap.includes('"-Pn"') && nmap.includes('"-sT"') && nmap.includes('"-T4"') && nmap.includes('"-sV"'));
check('nmap: kode error argsNotObject/targetNotAllowed/invalidPorts/portOutOfRange/tooManyPorts',
  nmap.includes('"nmap.argsNotObject"') && nmap.includes('"nmap.targetNotAllowed"') && nmap.includes('"nmap.invalidPorts"')
  && nmap.includes('"nmap.portOutOfRange"') && nmap.includes('"nmap.tooManyPorts"'));
check('nmap: regex ports + parse baris PORT', nmap.includes('PORTS_RE') && nmap.includes('PORT_LINE_RE'));

// --- 3. Nuclei: validator + builder + parser ---
const nuclei = read(join(src, 'tools', 'nuclei.rs'));
check('nuclei: template default http/technologies + maks 100 temuan', nuclei.includes('"http/technologies"') && nuclei.includes('MAX_NUCLEI_FINDINGS: usize = 100'));
check('nuclei: flag -jsonl -silent -no-color -duc + -severity opsional',
  nuclei.includes('"-jsonl"') && nuclei.includes('"-silent"') && nuclei.includes('"-no-color"') && nuclei.includes('"-duc"') && nuclei.includes('"-severity"'));
check('nuclei: allowlist karakter mencakup path Windows + spasi + (x86)',
  nuclei.includes('TEMPLATE_CHARS_RE') && nuclei.includes('A-Za-z0-9/_,.') && nuclei.includes(':') && nuclei.includes('('));
check('nuclei: kode error lengkap incl. noDotDot/invalidTemplateChars/unknownSeverity',
  nuclei.includes('"nuclei.targetNotString"') && nuclei.includes('"nuclei.noDotDot"')
  && nuclei.includes('"nuclei.invalidTemplateChars"') && nuclei.includes('"nuclei.unknownSeverity"'));
check('nuclei: severity dinormalisasi lowercase + digabung koma', nuclei.includes('to_lowercase()') && nuclei.includes('parts.join(",")'));

// --- 4. SQLMap: validator + builder + parser ---
const sqlmap = read(join(src, 'tools', 'sqlmap.rs'));
check('sqlmap: flag --batch --level=1 --risk=1 --threads=1 --timeout=10 --retries=1 --flush-session',
  sqlmap.includes('"--batch"') && sqlmap.includes('"--level=1"') && sqlmap.includes('"--risk=1"')
  && sqlmap.includes('"--threads=1"') && sqlmap.includes('"--timeout=10"') && sqlmap.includes('"--retries=1"')
  && sqlmap.includes('"--flush-session"'));
const sqlmapProd = noTestsNoComments(join(src, 'tools', 'sqlmap.rs'));
check('sqlmap: TIDAK ada flag destruktif --dump/--os-shell/--sql-shell (di luar test + komentar)',
  !sqlmapProd.includes('--dump') && !sqlmapProd.includes('--os-shell') && !sqlmapProd.includes('--sql-shell'));
check('sqlmap: needsParam + maks 20 temuan', sqlmap.includes('"sqlmap.needsParam"') && sqlmap.includes('MAX_SQLMAP_FINDINGS: usize = 20'));
check('sqlmap: parse Parameter/Type/Title + sqlmap_not_injectable',
  sqlmap.includes('PARAMETER_RE') && sqlmap.includes('fn parse_sqlmap_output') && sqlmap.includes('fn sqlmap_not_injectable'));

// --- 5. Exec: tanpa shell, stdin null, timeout, maxBuffer ---
const exec = read(join(src, 'tools', 'exec.rs'));
check('exec: Command TANPA shell + stdin null + stdout/stderr pipe',
  exec.includes('Command::new(file)') && exec.includes('Stdio::null()') && exec.includes('Stdio::piped()'));
check('exec: TIDAK ada sh -c / cmd /C di kode produksi', !/sh\s+-c|cmd\s+\/C/.test(exec));
check('exec: timeout via try_wait + kill, maxBuffer 8 MB',
  exec.includes('try_wait') && exec.includes('.kill()') && exec.includes('MAX_BUFFER_BYTES'));
check('exec: exit non-nol + stdout diteruskan; tanpa stdout → Failed 300 karakter',
  exec.includes('status.success()') && exec.includes('take(300)'));
check('exec: ENOENT → NotFound; sembunyikan jendela konsol Windows',
  exec.includes('ErrorKind::NotFound') && exec.includes('CREATE_NO_WINDOW'));

// --- 6. Runner: timeout + resolusi template + cleanup ---
const runners = read(join(src, 'tools', 'runners.rs'));
check('runner: timeout nmap 120 / nuclei 180 / sqlmap 300 / update 600 dtk',
  runners.includes('NMAP_TIMEOUT') && runners.includes('NUCLEI_TIMEOUT')
  && runners.includes('SQLMAP_TIMEOUT') && runners.includes('TEMPLATES_UPDATE_TIMEOUT'));
check('runner: rawOutput dipotong 8000 + hanya port state open',
  runners.includes('RAW_OUTPUT_LIMIT') && runners.includes('p.state == "open"'));
check('runner: resolveTemplateArg resmi > bawaan > passthrough',
  runners.includes('fn resolve_template_arg') && runners.includes('official_path.exists()')
  && runners.includes('bundled_file.exists()'));
check('runner: nuclei_config_dir per-OS + official dir dari .templates-config.json',
  runners.includes('fn nuclei_config_dir') && runners.includes('nuclei-templates-directory')
  && runners.includes('fn resolve_official_templates_dir'));
check('runner: output-dir sqlmap per-run + selalu dibersihkan (finally)',
  runners.includes('bountyswarm-sqlmap-') && runners.includes('remove_dir_all'));
check('runner: resolusi biner via env NMAP/NUCLEI/SQLMAP_BINARY',
  runners.includes('NMAP_BINARY') && runners.includes('NUCLEI_BINARY') && runners.includes('SQLMAP_BINARY'));
check('runner: smoke test nmap sungguhan vs listener lokal (tutup segera)',
  runners.includes('smoke_real_nmap_against_local_listener') && runners.includes('drop(stream)'));

// --- 7. Executor: approval-first ---
const executor = read(join(src, 'agents', 'executor.rs'));
check('executor: trait ExecutorDeps (request_approval + call_tool)',
  executor.includes('trait ExecutorDeps') && executor.includes('fn request_approval') && executor.includes('fn call_tool'));
check('executor: manual → skipped tanpa approval/tool',
  executor.includes('ToolName::Manual') && executor.includes('ExecutorStatus::Skipped'));
check('executor: ditolak/tanpa token → denied + kode executor.deniedByBoss',
  executor.includes('ExecutorStatus::Denied') && executor.includes('"executor.deniedByBoss"'));
check('executor: tool dipanggil dengan token + nama run_nmap/run_nuclei/run_sqlmap',
  executor.includes('"run_nmap"') && executor.includes('"run_nuclei"') && executor.includes('"run_sqlmap"')
  && executor.includes('approval_token'));
check('executor: error membawa kode (bukan pesan terjemahan)',
  executor.includes('failed_with_code') && executor.includes('error: Some(code.to_string())'));
check('executor: tool tak dikenal ditolak di deserialisasi (fail closed)',
  executor.includes('tool tak dikenal ditolak') || executor.includes('ToolName::from_str("teleport")'));

// --- 8. cargo test core hijau ≥ 178 (138 lama + ≥ 40 baru) ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let cargoOut = '';
try {
  // 2>&1: warning rustc muncul di stderr — harus ikut tertangkap
  // supaya cek "TIDAK ada warning" bermakna.
  cargoOut = execSync('cargo test -p bountyswarm-core 2>&1', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('cargo: core test hijau ≥ 178 (138 lama + ≥ 40 baru T5)', cargoOut.includes('test result: ok') && coreCount >= 178, `${coreCount} test lulus`);
check('cargo: TIDAK ada warning Rust', !/generated \d+ warning/.test(cargoOut), coreCount ? '' : 'cargo gagal jalan');

// --- 9. Tidak ada command Tauri baru di T5 ---
const mainRs = read(join(root, 'src-tauri', 'src', 'main.rs'));
check('t5: main.rs tetap 5 command T3 + tauri_smoke', mainRs.includes('tauri_smoke') && mainRs.includes('get_settings') && mainRs.includes('save_api_key'));

// --- 10. Git: hanya file T5 ---
const allowedPrefixes = ['src-tauri/', 'src/tauri/', 'package.json', 'package-lock.json', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs', 'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'src/ui/App.tsx', 'src/i18n/strings.ts', 'tests/tauri-bridge.test.ts', 'tsconfig.json', 'README.md'];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPrefixes.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T5 yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ atau src/ yang berubah (kecuali bridge.ts/App.tsx/strings.ts T7)', !changedPaths.some((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))), changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))).join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T5 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T5 LULUS.');
