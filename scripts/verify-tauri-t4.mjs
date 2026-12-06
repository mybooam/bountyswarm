/**
 * Verifikasi Tauri T4 — LLM providers + crew (Planner/Analyst/Reporter).
 *
 * - Modul llm/agents di `bountyswarm-core`: endpoint + model default +
 *   header auth persis TS; timeout 90/180/5; router berurutan +
 *   mengumpulkan attempts; TEAM 4 agen + modelPriority verbatim;
 *   PORT_RULES 9 port + severity persis; parsePlanJson memaksa
 *   requiresApproval; tidak ada kunci hardcode (di luar test).
 * - `cargo test -p bountyswarm-core` harus HIJAU (≥ 107 test:
 *   47 lama + ≥ 60 baru) — provider hanya teruji via stub HTTP lokal,
 *   BUKAN API sungguhan.
 * - Executor TIDAK di-port di T4 (T5). Tidak ada `#[tauri::command]`
 *   baru — command Rust tetap 5 dari T3.
 * - File Electron tidak berubah: `git status --porcelain` hanya boleh
 *   berisi file T4 (allowlist di bawah).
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
/// dipakai cek "tidak ada kunci hardcode" supaya kunci PALSU di test
/// tidak dihitung.
function noTests(p) {
  const text = read(p);
  const idx = text.indexOf('#[cfg(test)]');
  return idx === -1 ? text : text.slice(0, idx);
}

// --- 1. Struktur modul core ---
const llmFiles = ['mod.rs', 'http.rs', 'ollama.rs', 'gemini.rs', 'deepseek.rs', 'claude.rs', 'agent_models.rs'];
for (const f of llmFiles) {
  check(`struktur: src/llm/${f} ada`, existsSync(join(src, 'llm', f)));
}
for (const f of ['mod.rs', 'team.rs', 'crew.rs']) {
  check(`struktur: src/agents/${f} ada`, existsSync(join(src, 'agents', f)));
}
check('struktur: src/validate.rs ada', existsSync(join(src, 'validate.rs')));
check('struktur: src/test_support.rs ada (stub HTTP lokal)', existsSync(join(src, 'test_support.rs')));
const libRs = read(join(src, 'lib.rs'));
check('struktur: lib.rs mendeklarasikan llm + agents + validate', libRs.includes('pub mod llm;') && libRs.includes('pub mod agents;') && libRs.includes('pub mod validate;'));

// --- 2. Model default + endpoint + header auth ---
const ollama = read(join(src, 'llm', 'ollama.rs'));
check('ollama: model default llama3.1:8b + base 127.0.0.1:11434', ollama.includes('"llama3.1:8b"') && ollama.includes('"http://127.0.0.1:11434"'));
check('ollama: POST /api/generate stream:false + /api/tags', ollama.includes('/api/generate') && ollama.includes('/api/tags') && ollama.includes('"stream": false'));
check('ollama: temperature default 0.2 + num_predict 1024', ollama.includes('unwrap_or(0.2)') && ollama.includes('unwrap_or(1024)'));
check('ollama: pesan ECONNREFUSED + ollama pull', ollama.includes('ollama serve') && ollama.includes('ollama pull <model>'));
const gemini = read(join(src, 'llm', 'gemini.rs'));
check('gemini: model default gemini-2.5-flash', gemini.includes('"gemini-2.5-flash"'));
check('gemini: endpoint generateContent + header x-goog-api-key', gemini.includes('generativelanguage.googleapis.com') && gemini.includes(':generateContent') && gemini.includes('"x-goog-api-key"'));
check('gemini: parse candidates[0].content.parts[].text', gemini.includes('candidates') && gemini.includes('"parts"'));
const deepseek = read(join(src, 'llm', 'deepseek.rs'));
check('deepseek: model default deepseek-chat + endpoint chat/completions', deepseek.includes('"deepseek-chat"') && deepseek.includes('api.deepseek.com/chat/completions'));
check('deepseek: Bearer + parse choices[0].message.content', deepseek.includes('Bearer ') && deepseek.includes('choices') && deepseek.includes('"message"'));
const claude = read(join(src, 'llm', 'claude.rs'));
check('claude: model default claude-sonnet-4-5 + endpoint /v1/messages', claude.includes('"claude-sonnet-4-5"') && claude.includes('api.anthropic.com/v1/messages'));
check('claude: header x-api-key + anthropic-version 2023-06-01', claude.includes('"x-api-key"') && claude.includes('"anthropic-version", "2023-06-01"'));
check('claude: parse content[] type=text', claude.includes('"content"') && claude.includes('"text"'));

// --- 3. Timeout + error HTTP bersama ---
const http = read(join(src, 'llm', 'http.rs'));
check('http: timeout default cloud 90 detik', http.includes('Duration::from_secs(90)'));
check('http: 429 → rate limit + 401/403 → key ditolak', http.includes('rate limit (429)') && http.includes('menolak API key'));
check('http: detail error dipotong 200 karakter', http.includes('take(200)'));
check('http: TLS ureq rustls (tanpa OpenSSL)', !read(join(core, 'Cargo.toml')).includes('openssl'));
const lock = read(join(root, 'src-tauri', 'Cargo.lock'));
check('http: Cargo.lock tidak berisi openssl/native-tls', !/name = "(openssl|native-tls)"/.test(lock));
check('ollama: timeout generate 180 dtk + status 5 dtk', ollama.includes('Duration::from_secs(180)') && ollama.includes('Duration::from_secs(5)'));

// --- 4. Router + generateText ---
const modRs = read(join(src, 'llm', 'mod.rs'));
check('router: mencoba berurutan + mengumpulkan attempts', modRs.includes('AllFailed') && modRs.includes('attempts.push') && modRs.includes('Semua provider gagal'));
check('router: LlmNotConfiguredError verbatim', modRs.includes('belum dikonfigurasi (Fase 2)'));
check('generate: Ollama tanpa key, cloud lewat get_api_key', modRs.includes('if id == ProviderId::Ollama') && modRs.includes('get_api_key'));
check('generate: model eksplisit hanya untuk Ollama', modRs.includes('model eksplisit hanya untuk Ollama') && modRs.includes('if id == ProviderId::Ollama'));
const agentModels = read(join(src, 'llm', 'agent_models.rs'));
check('agentModels: ollama selalu cadangan terakhir', agentModels.includes("if !out.contains(&ProviderId::Ollama)"));

// --- 5. TEAM + planFromCommand ---
const team = read(join(src, 'agents', 'team.rs'));
for (const [variant, role, prio] of [
  ['Planner', 'Strategist', 'gemini:free'],
  ['Executor', 'Tool Executor', 'deepseek:cheap'],
  ['Analyst', 'Validator', 'deepseek:reasoning'],
  ['Reporter', 'Report Writer', 'claude:credit'],
]) {
  check(`team: ${variant} ${role} + ${prio}`, team.includes(`AgentId::${variant}`) && team.includes(`"${role}"`) && team.includes(`"${prio}"`));
}
check('team: modelPriority verbatim lengkap', team.includes('"gemini:free", "ollama:local"') && team.includes('"deepseek:cheap", "codex:cli"') && team.includes('"deepseek:reasoning", "ollama:local"') && team.includes('"claude:credit", "gemini:free"'));
check('team: planFromCommand + templates http/technologies', team.includes('fn plan_from_command') && team.includes('"http/technologies"'));

// --- 6. Crew: Planner / Analyst / Reporter ---
const crew = read(join(src, 'agents', 'crew.rs'));
check('crew: prompt Planner menuntut JSON ONLY', crew.includes('Reply with JSON ONLY'));
check('crew: parsePlanJson memaksa requiresApproval', crew.includes('requires_approval: tool != ToolName::Manual'));
check('crew: parsePlanJson maks 8 step', crew.includes('.take(8)'));
check('crew: prompt Analyst + aturan port terbuka saja', crew.includes('Only OPEN ports with evidence become findings'));
const portRules = [
  [21, 'Medium'], [23, 'High'], [22, 'Medium'], [80, 'Info'], [443, 'Info'],
  [3306, 'High'], [5432, 'High'], [6379, 'High'], [27017, 'High'],
];
let rulesOk = true;
for (const [port, sev] of portRules) {
  if (!new RegExp(`${port} => Some\\(\\(\\s*Severity::${sev}`).test(crew)) rulesOk = false;
}
check('crew: PORT_RULES 9 port + severity persis', rulesOk, portRules.map(([p, s]) => `${p}:${s}`).join(' '));
check('crew: analyzeLocally confidence low + nuclei medium', crew.includes('confidence: Confidence::Low') && crew.includes('confidence: Confidence::Medium'));
check('crew: sqlmap vulnerable → high, bersih → discarded', crew.includes('severity: Severity::High') && crew.includes('tidak ada parameter yang terbukti rentan'));
check('crew: buildReportLocally struktur Markdown persis', crew.includes('# Laporan Bug Bounty') && crew.includes('## Steps to Reproduce') && crew.includes('**Status:** DRAF'));
check('crew: Reporter <50 karakter → fallback', crew.includes('markdown.len() < 50') && crew.includes('terlalu pendek'));
check('crew: Executor TIDAK di-port di T4', !crew.includes('run_executor_step') && !crew.includes('fn runExecutorStep'));

// --- 7. Tidak ada kunci hardcode (di luar test) ---
const prodSources = [...llmFiles.map((f) => join(src, 'llm', f)), join(src, 'agents', 'team.rs'), join(src, 'agents', 'crew.rs'), join(src, 'validate.rs')];
const keyHits = prodSources.filter((p) => /(sk-[A-Za-z0-9]|AIza[0-9A-Za-z_-]{10}|sk-proj-)/.test(noTests(p)));
check('keamanan: tidak ada kunci API hardcode di kode produksi', keyHits.length === 0, keyHits.join(', ') || 'bersih');

// --- 8. cargo test core hijau ≥ 107 (47 lama + ≥ 60 baru) ---
const cargoEnv = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
let cargoOut = '';
try {
  cargoOut = execSync('cargo test -p bountyswarm-core', { encoding: 'utf-8', cwd: join(root, 'src-tauri'), env: cargoEnv });
} catch (e) {
  cargoOut = (e.stdout ?? '').toString() + (e.stderr ?? '').toString();
}
const passedMatch = cargoOut.match(/test result: ok\. (\d+) passed/);
const coreCount = passedMatch ? Number(passedMatch[1]) : 0;
check('cargo: core test hijau ≥ 107 (47 lama + ≥ 60 baru T4)', cargoOut.includes('test result: ok') && coreCount >= 107, `${coreCount} test lulus`);

// --- 9. Dependensi core ---
const coreCargo = read(join(core, 'Cargo.toml'));
check('cargo: ureq 3 + regex + url di core', coreCargo.includes('ureq = "3"') && coreCargo.includes('regex = "1"') && coreCargo.includes('url = "2"'));
check('cargo: TIDAK ada dependensi tauri di core', !/^tauri\s*=/m.test(coreCargo) && !/^tauri-build\s*=/m.test(coreCargo));

// --- 10. Tidak ada command Tauri baru di T4 ---
const mainRs = read(join(root, 'src-tauri', 'src', 'main.rs'));
check('t4: main.rs tetap 5 command T3 + tauri_smoke', mainRs.includes('tauri_smoke') && mainRs.includes('get_settings') && mainRs.includes('save_api_key'));

// --- 11. Git: hanya file T4 ---
const allowedPrefixes = ['src-tauri/', 'src/tauri/', 'package.json', 'package-lock.json', 'scripts/verify-tauri-t1.mjs', 'scripts/verify-tauri-t2.mjs', 'scripts/verify-tauri-t3.mjs', 'scripts/verify-tauri-t4.mjs', 'scripts/verify-tauri-t5.mjs', 'scripts/verify-tauri-t6.mjs', 'scripts/verify-tauri-t7.mjs', 'scripts/verify-tauri-t8.mjs', 'src/ui/App.tsx', 'src/i18n/strings.ts', 'tests/tauri-bridge.test.ts', 'tsconfig.json', 'README.md'];
let porcelain = '';
try {
  porcelain = execSync('git status --porcelain', { encoding: 'utf-8', cwd: root });
} catch { /* bukan repo git — lewati cek ini */ }
const changedPaths = porcelain.split('\n').map((l) => l.slice(3)).filter(Boolean);
const outside = changedPaths.filter((p) => !allowedPrefixes.some((a) => p === a || p.startsWith(a)));
check('git: hanya file T4 yang berubah', outside.length === 0, outside.join(', ') || `${changedPaths.length} path`);
check('git: tidak ada file electron/ atau src/ yang berubah (kecuali bridge.ts/App.tsx/strings.ts T7)', !changedPaths.some((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))), changedPaths.filter((p) => p.startsWith('electron/') || (p.startsWith('src/') && !['src/tauri/bridge.ts', 'src/ui/App.tsx', 'src/i18n/strings.ts'].includes(p))).join(', '));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Tauri T4 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Tauri T4 LULUS.');
