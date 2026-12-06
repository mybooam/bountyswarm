/**
 * Verifikasi Fase 25 — pesan error main process bilingual.
 *
 * - Katalog error (src/i18n/errors.ts) dibundel esbuild: paritas
 *   ID/EN, fallback kode tak dikenal, interpolasi, label aksi H1,
 *   translateIpcError (CodedError diterjemahkan, error biasa lolos).
 * - Tidak ada lagi `throw new Error('...Indonesia...')` di modul
 *   main-side user-facing (daftar pengecualian internal eksplisit:
 *   crew.ts parse LLM + fallback, llm/*, keyVault pesan Inggris,
 *   mcp/server.ts bind startup).
 * - main.ts: wrapper ipc + currentLang (diisi saat load + save-settings
 *   + pulihkan cadangan), handler IPC memakai wrapper.
 * - validateBackupFile menerjemahkan daftar error sesuai lang.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bundlePath = join(tmpdir(), `bountyswarm-v25-errors-${process.pid}.mjs`);
await build({
  entryPoints: ['src/i18n/errors.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { ERROR_STRINGS, errorMessage, translateIpcError, CodedError } = await import(pathToFileURL(bundlePath).href);
const { rmSync } = await import('node:fs');
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const idCodes = Object.keys(ERROR_STRINGS.id);
const enCodes = Object.keys(ERROR_STRINGS.en);
check('katalog: paritas ID/EN', idCodes.length === enCodes.length && idCodes.every((c) => enCodes.includes(c)), `${idCodes.length} kode`);
check('katalog: tak ada nilai kosong', idCodes.every((c) => ERROR_STRINGS.id[c].trim() && ERROR_STRINGS.en[c].trim()));
check('fallback: kode tak dikenal → kodenya', errorMessage('x.y.z', 'en') === 'x.y.z');
check('interpolasi: params', errorMessage('scope.duplicateHandle', 'en', { handle: 'acme' }) === 'Scope: duplicate handle: acme.');
check('aksi H1: label diterjemahkan', errorMessage('h1.notFound', 'en', { action: 'import' }).includes('Importing HackerOne reports'));
const translated = translateIpcError(new CodedError('schedule.invalidTime'), 'en');
check('translateIpcError: CodedError → EN', translated instanceof Error && !(translated instanceof CodedError) && translated.message.includes('HH:MM'));
const plain = new Error('upstream boom');
check('translateIpcError: error biasa lolos', translateIpcError(plain, 'en') === plain);

// Tidak ada lagi throw new Error ber-Bahasa Indonesia di modul user-facing.
const USER_FACING = [
  'electron/main.ts',
  'electron/settingsStore.ts',
  'electron/schedulesStore.ts',
  'electron/scanHistory.ts',
  'electron/backupStore.ts',
  'electron/hackeroneReportsStore.ts',
  'electron/scopeStore.ts',
  'electron/integrations/hackerone.ts',
  'electron/mcp/client.ts',
  'electron/mcp/nmap.ts',
  'electron/mcp/nuclei.ts',
  'electron/mcp/sqlmap.ts',
  'src/tools/nmap.ts',
  'src/tools/nuclei.ts',
  'src/tools/sqlmap.ts',
  'src/scope/scope.ts',
  'src/schedules/schedules.ts',
  'src/backup/backup.ts',
];
const ID_WORDS = /\b(tidak|tidak valid|gagal|wajib|harus|belum|bukan|diizinkan|terlalu|rusak|kosong|ditolak)\b/;
const leftovers = [];
for (const f of USER_FACING) {
  const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf-8');
  src.split('\n').forEach((line, i) => {
    if (/throw new (Error|HackerOneError|McpClientError|NmapError|NucleiError|SqlmapError)\(/.test(line) && ID_WORDS.test(line)) {
      leftovers.push(`${f}:${i + 1}: ${line.trim().slice(0, 90)}`);
    }
  });
}
check('tidak ada throw Error Indonesia di modul user-facing', leftovers.length === 0, leftovers.slice(0, 3).join(' | '));
// Pengecualian internal memang masih ada (didokumentasikan): crew parse LLM, llm/*, keyVault Inggris, server bind.
const crewSrc = readFileSync(new URL('../src/agents/crew.ts', import.meta.url), 'utf-8');
check('internal: parse error crew tetap ada (fallback LLM)', /Output Planner bukan JSON/.test(crewSrc));

const mainSrc = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('main: wrapper ipc + translateIpcError', mainSrc.includes('function ipc(channel: string') && mainSrc.includes('translateIpcError(e, currentLang)'));
const ipcCount = (mainSrc.match(/\n  ipc\('/g) || []).length;
check('main: semua handler IPC memakai wrapper', ipcCount >= 40, `${ipcCount} handler`);
check('main: currentLang diisi di load + save-settings', mainSrc.includes('currentLang = s.language;') && mainSrc.includes('currentLang = appSettings.language;'));
check('main: notifikasi + pipeline memakai t(currentLang', mainSrc.includes("t(currentLang, 'notify.scanTitle')") && mainSrc.includes("t(currentLang, 'pipeline.verifying')"));
check('main: execute-command note memakai t(currentLang', mainSrc.includes("t(currentLang, 'main.planNoteLlm')"));
check('main: validateBackupFile pakai currentLang', mainSrc.includes('validateBackupFile(parsed, currentLang)'));
check('main: runExecutorStep menerima currentLang', mainSrc.includes('runExecutorStep(step, deps, currentLang)'));

const backupBundle = join(tmpdir(), `bountyswarm-v25-backup-${process.pid}.mjs`);
await build({
  entryPoints: ['src/backup/backup.ts'],
  bundle: true,
  format: 'esm',
  outfile: backupBundle,
  logLevel: 'silent',
});
const { validateBackupFile } = await import(pathToFileURL(backupBundle).href);
rmSync(backupBundle, { force: true });
{
  const bad = { app: 'X', version: 99, exportedAt: 'x', scope: null, scans: null, schedules: null, settings: null, auditLog: null };
  const en = validateBackupFile(bad, 'en');
  const id = validateBackupFile(bad, 'id');
  check('backup: daftar error EN', !en.ok && en.errors.join(' ').includes('not a BountySwarm backup'));
  check('backup: daftar error ID (default)', !id.ok && id.errors.join(' ').includes('bukan cadangan BountySwarm'));
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 25 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 25 LULUS.');
