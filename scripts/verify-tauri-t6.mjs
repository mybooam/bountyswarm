/**
 * Verifikasi Tauri T6 — MCP server + pipeline (full-scan).
 *
 * - `mcp::approvals`: ApprovalStore + stableStringify, semantik persis
 *   TS (token 32 byte hex, SHA-256 dari args, sekali pakai, TTL
 *   default 10 menit, prune).
 * - `mcp::server`: server HTTP JSON-RPC 2.0 di atas tiny_http (pure
 *   Rust, sinkron): bind HANYA 127.0.0.1:0, Bearer wajib (401), hanya
 *   POST /mcp (404), method initialize/tools/list/tools/call, kode
 *   -32600/-32601/-32602/-32700, body maks 1 MB, approvalToken
 *   diverifikasi SEBELUM tool jalan, error tool -> result isError.
 *   Penyimpangan yang didokumentasikan: body > 1 MB ditolak dengan
 *   413 (bukan koneksi diputus) karena tiny_http tidak punya API
 *   destroy — Drop Request malah mengirim 500 kosong.
 * - `mcp::client`: callMcpTool + listMcpTools via ureq (tanpa fitur
 *   json — pola llm/http.rs T4), pemetaan error mcp.unreachable /
 *   unauthorized / noContent / nonJson / listFailed, id UUID v4.
 * - `scope`: port minimal src/scope/scope.ts — localhost + IP privat
 *   SELALU in scope, `*.example.com` cocok subdomain (bukan apex),
 *   hostOfTarget; TANPA file scope.json (store jadi fase lain).
 * - `pipeline`: run_scan_pipeline + request_tool_run, semua efek
 *   samping di-inject lewat trait (ExecutorDeps T5, LlmGenerate T4,
 *   PipelineEvents, ScanRecorder, ApprovalRequester); single-flight
 *   guard, scopeGate SEBELUM approval, denied-scope lanjut ke step
 *   berikut, mode interactive vs preapproved (token diterbitkan
 *   langsung, audit approval.granted {preapproved:true}), recorder
 *   best-effort (gagal catat -> audit scan.record_failed, scan tetap
 *   sukses), validate_plan_payload persis main.ts (termasuk quirk
 *   host nuclei/sqlmap tidak diizinkan -> plan.invalidTargetUrl).
 * - YANG TIDAK ADA di T6: notifikasi OS, file scope.json/schedules/
 *   history stores, command Tauri pipeline, dialog persetujuan UI
 *   (hanya trait ApprovalRequester di core).
 * - `cargo test -p bountyswarm-core` harus HIJAU (≥ 248 test:
 *   198 lama + ≥ 50 baru) — termasuk test server HTTP SUNGGUHAN di
 *   127.0.0.1:0 + client sungguhan (401/404/-32700/413, token
 *   sekali pakai lewat HTTP) dan pipeline dengan stub.
 * - Tidak ada `#[tauri::command]` baru — command Rust tetap 5 dari T3.
 * - File Electron tidak berubah: `git status --porcelain` hanya boleh
 *   berisi file T6 (allowlist di bawah).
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

/// Kode sumber tanpa modul test (`#[cfg(test)]` sampai akhir file).
function noTests(p) {
  const text = read(p);
  const idx = text.indexOf('#[cfg(test)]');
  return idx === -1 ? text : text.slice(0, idx);
}

// --- 1. Struktur modul core ---
for (const f of ['mod.rs', 'approvals.rs', 'client.rs', 'server.rs']) {
  check(`struktur: src/mcp/${f} ada`, existsSync(join(src, 'mcp', f)));
}
check('struktur: src/pipeline.rs ada', existsSync(join(src, 'pipeline.rs')));
check('struktur: src/scope.rs ada', existsSync(join(src, 'scope.rs')));
const libRs = read(join(src, 'lib.rs'));
check('struktur: lib.rs mendeklarasikan mcp', libRs.includes('pub mod mcp;'));
check('struktur: lib.rs mendeklarasikan pipeline', libRs.includes('pub mod pipeline;'));
check('struktur: lib.rs mendeklarasikan scope', libRs.includes('pub mod scope;'));
const cargoToml = read(join(core, 'Cargo.toml'));
check('struktur: core Cargo.toml memakai tiny_http + rand + sha2 + uuid',
  cargoToml.includes('tiny_http') && cargoToml.includes('rand')
  && cargoToml.includes('sha2') && cargoToml.includes('uuid'));

// --- 2. Approvals: ApprovalStore + stableStringify ---
const approvals = read(join(src, 'mcp', 'approvals.rs'));
check('approvals: token 32 byte acak hex (rand) + hash SHA-256 (sha2)',
  approvals.includes('random_token_hex') && approvals.includes('sha256_hex')
  && approvals.includes('rand::rng()') && approvals.includes('[u8; 32]')
  && approvals.includes('Sha256'));
check('approvals: TTL default 10 menit',
  approvals.includes('DEFAULT_APPROVAL_TTL') && approvals.includes('10 * 60'));
check('approvals: issue/verify/prune + sekali pakai (used=true)',
  approvals.includes('pub fn issue(') && approvals.includes('pub fn verify(')
  && approvals.includes('pub fn prune(') && approvals.includes('used: false')
  && approvals.includes('used = true'));
check('approvals: stableStringify kunci objek diurutkan (rekursif)',
  approvals.includes('pub fn stable_stringify') && approvals.includes('keys.sort()')
  && approvals.includes('stable_stringify(&map['));
check('approvals: verify menolak tidak ada/dipakai/kedaluwarsa/tool-target-hash tidak cocok',
  approvals.includes('grant.used') && approvals.includes('expires_at')
  && approvals.includes('grant.tool != tool') && approvals.includes('args_hash'));

// --- 3. Server MCP: tiny_http + JSON-RPC ---
const server = read(join(src, 'mcp', 'server.rs'));
check('server: tiny_http + bind 127.0.0.1:0 (port ephemeral)',
  server.includes('tiny_http') && server.includes('"127.0.0.1:0"'));
check('server: Bearer wajib, tanpa/salah -> 401',
  server.includes('Bearer ') && server.includes('401'));
check('server: hanya POST /mcp, selain itu 404',
  server.includes('Method::Post') && server.includes('404')
  && server.includes('Not found. MCP endpoint: POST /mcp.'));
check('server: method initialize/tools/list/tools/call + protocolVersion 2024-11-05',
  server.includes('"initialize"') && server.includes('"tools/list"')
  && server.includes('"tools/call"') && server.includes('"2024-11-05"'));
check('server: serverInfo bountyswarm-mcp 0.5.0 + tools/list 3 tool',
  server.includes('"bountyswarm-mcp"') && server.includes('"0.5.0"')
  && server.includes('"run_nmap"') && server.includes('"run_nuclei"')
  && server.includes('"run_sqlmap"'));
check('server: kode JSON-RPC -32600/-32601/-32602/-32700',
  server.includes('-32600') && server.includes('-32601')
  && server.includes('-32602') && server.includes('-32700'));
check('server: body maks 1 MB (MAX_BODY_BYTES) + 413 terdokumentasi',
  server.includes('MAX_BODY_BYTES: usize = 1024 * 1024') && server.includes('413'));
check('server: approvalToken diverifikasi SEBELUM tool jalan + token bekas ditolak',
  server.includes('store.verify(&approval_token') && server.includes('Tool TIDAK dijalankan'));
check('server: argumen tidak valid -> -32602 + data.errorCode',
  server.includes('"errorCode"') && server.includes('e.code.clone()'));
check('server: error tool -> result isError:true (bukan JSON-RPC error)',
  server.includes('"isError": true') || server.includes('isError'));
check('server: runner default memanggil runner T5 (run_nmap_default/dll)',
  server.includes('run_nmap_default') && server.includes('run_nuclei_default')
  && server.includes('run_sqlmap_default'));
check('server: runner di-inject (RunToolFn) + start/stop bersih (recv_timeout + join)',
  server.includes('RunToolFn') && server.includes('recv_timeout')
  && (server.includes('thread.join()') || server.includes('t.join()')));
check('server: TIDAK memanggil audit (token tidak pernah di-audit)',
  !server.includes('audit('));

// --- 4. Client MCP ---
const client = read(join(src, 'mcp', 'client.rs'));
check('client: callMcpTool + listMcpTools via ureq',
  client.includes('pub fn call_mcp_tool') && client.includes('pub fn list_mcp_tools')
  && client.includes('ureq'));
check('client: pemetaan error mcp.unreachable/unauthorized/noContent/nonJson/listFailed',
  client.includes('"mcp.unreachable"') && client.includes('"mcp.unauthorized"')
  && client.includes('"mcp.noContent"') && client.includes('"mcp.nonJson"')
  && client.includes('"mcp.listFailed"'));
check('client: id request UUID v4 + errorCode diteruskan sebagai kode',
  client.includes('Uuid::new_v4') && client.includes('"errorCode"'));
check('client: timeout total 660 dtk (lebih panjang dari sqlmap 300 dtk)',
  client.includes('MCP_CLIENT_TIMEOUT') && client.includes('660'));

// --- 5. Scope (port minimal) ---
const scope = read(join(src, 'scope.rs'));
check('scope: check_scope + ScopeCheck (Local/Program/Denied) + host_of_target',
  scope.includes('pub fn check_scope') && scope.includes('ScopeCheck::Local')
  && scope.includes('ScopeCheck::Program') && scope.includes('ScopeCheck::Denied')
  && scope.includes('pub fn host_of_target'));
check('scope: localhost + IP privat SELALU in scope',
  scope.includes('is_local_host') && scope.includes('ScopeCheck::Local'));
check('scope: *.example.com cocok subdomain (bukan apex)',
  scope.includes('fn domain_matches') && scope.includes('ends_with'));
check('scope: TIDAK ada load/save scope.json di T6 (store jadi fase lain)',
  !scope.includes('std::fs') && !scope.includes('fn load_scope')
  && !scope.includes('fn save_scope'));

// --- 6. Pipeline ---
const pipeline = read(join(src, 'pipeline.rs'));
check('pipeline: run_scan_pipeline + request_tool_run + PipelineRunner',
  pipeline.includes('pub fn run_scan_pipeline') && pipeline.includes('pub fn request_tool_run')
  && pipeline.includes('pub struct PipelineRunner'));
check('pipeline: trait PipelineEvents + ScanRecorder + ApprovalRequester di-inject',
  pipeline.includes('pub trait PipelineEvents') && pipeline.includes('pub trait ScanRecorder')
  && pipeline.includes('pub trait ApprovalRequester'));
check('pipeline: ExecutorDeps T5 dipakai ulang (bukan duplikasi)',
  pipeline.includes('use crate::agents::executor') && pipeline.includes('ExecutorDeps'));
check('pipeline: LlmGenerate T4 untuk analyst/reporter',
  pipeline.includes('LlmGenerate') && pipeline.includes('run_analyst_task')
  && pipeline.includes('run_reporter_task'));
check('pipeline: single-flight guard (scan.alreadyRunning)',
  pipeline.includes('AtomicBool') && pipeline.includes('compare_exchange')
  && pipeline.includes('"scan.alreadyRunning"'));
check('pipeline: scopeGate SEBELUM approval + denied lanjut ke step berikut',
  pipeline.includes('fn scope_gate') && pipeline.includes('tool.blocked_out_of_scope')
  && pipeline.includes('ExecutorStatus::Denied'));
check('pipeline: preapproved menerbitkan token langsung + audit approval.granted {preapproved:true}',
  pipeline.includes('PreapprovedRequester') && pipeline.includes('ApprovalMode::Preapproved')
  && pipeline.includes('"preapproved": true'));
check('pipeline: urutan stage executor->analyst->reporter->done + audit analyst/reporter.completed',
  pipeline.includes('PipelineStage::Executor') && pipeline.includes('PipelineStage::Analyst')
  && pipeline.includes('PipelineStage::Reporter') && pipeline.includes('PipelineStage::Done')
  && pipeline.includes('AnalystCompleted') && pipeline.includes('ReporterCompleted'));
check('pipeline: recorder best-effort (scan.record_failed, scan tetap sukses)',
  pipeline.includes('ScanRecordFailed') && pipeline.includes('best-effort'));
check('pipeline: validate_plan_payload + quirk host nuclei/sqlmap -> plan.invalidTargetUrl',
  pipeline.includes('pub fn validate_plan_payload') && pipeline.includes('"plan.invalidTargetUrl"')
  && pipeline.includes('plan.invalidTarget') && pipeline.includes('plan.invalidSteps'));
check('pipeline: request-tool-run: tool tak dikenal + target invalid + pendingExists',
  pipeline.includes('"toolrun.unknownTool"') && pipeline.includes('"toolrun.targetInvalid"')
  && pipeline.includes('"approval.pendingExists"'));
check('pipeline: TIDAK ada notifikasi OS di T6 (ditunda ke app crate)',
  !pipeline.includes('Notification') && !pipeline.includes('notify('));
check('pipeline: McpExecutorDeps memetakan hasil per tool (openPorts/nuclei/sqlmap)',
  pipeline.includes('McpExecutorDeps') && pipeline.includes('open_ports')
  && pipeline.includes('nuclei_findings') && pipeline.includes('sqlmap_result'));

// --- 7. Token tidak pernah di-log ---
for (const [label, text] of [['mcp/approvals.rs', approvals], ['mcp/client.rs', client], ['mcp/server.rs', server], ['pipeline.rs', pipeline], ['scope.rs', scope]]) {
  check(`token: ${label} tanpa println!/eprintln!/dbg!`,
    !text.includes('println!') && !text.includes('eprintln!') && !text.includes('dbg!'));
}

// --- 8. cargo test core hijau ≥ 248 (198 lama + ≥ 50 baru) + 0 warning ---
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
check('cargo: core test hijau ≥ 248 (198 lama + ≥ 50 baru T6)', cargoOut.includes('test result: ok') && coreCount >= 248, `${coreCount} test lulus`);
check('cargo: TIDAK ada warning Rust', !/generated \d+ warning/.test(cargoOut), coreCount ? '' : 'cargo gagal jalan');

// --- 9. Tidak ada command Tauri baru di T6 ---
const mainRs = read(join(root, 'src-tauri', 'src', 'main.rs'));
check('t6: main.rs tetap 5 command T3 + tauri_smoke (T7: command pipeline kini ADA — dimiliki verify-tauri-t7)',
  mainRs.includes('tauri_smoke') && mainRs.includes('get_settings') && mainRs.includes('save_api_key'));

// --- 10. Git: hanya file T6 ---
const allowedPrefixes = ['src-tauri/', 'src/tauri/', 'package.json', 'package-lock.json', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs', 'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'src/ui/App.tsx', 'src/i18n/strings.ts', 'tests/tauri-bridge.test.ts', 'tsconfig.json', 'README.md'];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPrefixes.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T6 yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ atau src/ yang berubah (kecuali bridge.ts/App.tsx/strings.ts T7)', !changedPaths.some((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))), changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))).join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T6 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T6 LULUS.');
