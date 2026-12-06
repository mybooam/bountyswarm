/**
 * Verifikasi Fase 18 — cadangan/pulihkan data.
 *
 * - Modul murni src/backup/backup.ts dibundel dengan esbuild lalu diuji
 *   (validasi semua-atau-tidak-sama-sekali + dedupe audit).
 * - Store roundtrip dari dist-electron (backupStore diimpor main.ts).
 * - Struktural: IPC ekspor/impor + audit event + tombol UI.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v18-backup-${process.pid}.mjs`);
await build({
  entryPoints: ['src/backup/backup.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { buildBackupFile, validateBackupFile, backupFilename, auditLinesToAppend } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const parts = {
  scope: { programs: [{ handle: 'acme', domains: ['example.com'], tools: ['nmap'] }] },
  scans: [{ id: 'r1', createdAt: 1000, target: '127.0.0.1', program: null, source: 'llm', steps: [], findings: [], discarded: [], reportMarkdown: '# L' }],
  schedules: [],
  settings: { notificationsEnabled: true, theme: 'system', focusMode: false },
  auditLog: [{ ts: 't1', event: 'app.start' }],
};
const backup = buildBackupFile(parts);
check('cadangan: build menghasilkan file versi 1', backup.app === 'BountySwarm' && backup.version === 1 && backup.scans.length === 1);
check('cadangan: validasi lolos untuk file sendiri', validateBackupFile(backup).ok === true);
check('cadangan: scope rusak ditolak', validateBackupFile({ ...backup, scope: { programs: 'x' } }).ok === false);
check('cadangan: versi 2 ditolak', validateBackupFile({ ...backup, version: 2 }).ok === false);
check('cadangan: dedupe audit (1 baru dari 2)', auditLinesToAppend(['{"ts":"t1","event":"app.start"}'], [{ ts: 't1', event: 'app.start' }, { ts: 't2', event: 'x' }]).length === 1);
check('nama file: format tanggal', backupFilename(new Date(2026, 11, 6)) === 'bountyswarm-cadangan-2026-12-06.json');

// Store roundtrip dari hasil kompilasi main (backupStore diimpor main.ts).
const { readBackupParts, appendAuditLines } = await import('../dist-electron/electron/backupStore.js');
const { saveScope } = await import('../dist-electron/electron/scopeStore.js');
const { saveHistory } = await import('../dist-electron/electron/scanHistory.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v18-'));
await saveScope(dir, parts.scope);
await saveHistory(dir, parts.scans);
await appendAuditLines(dir, parts.auditLog);
const read = await readBackupParts(dir);
check('store: roundtrip scope+riwayat+audit', read.parts.scope.programs.length === 1 && read.parts.scans.length === 1 && read.parts.auditLog.length === 1, `${read.warnings.length} peringatan`);
rmSync(dir, { recursive: true, force: true });

const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('IPC: bounty:export-backup + bounty:import-backup ada', mainTs.includes('bounty:export-backup') && mainTs.includes('bounty:import-backup'));
check('IPC: impor memvalidasi dulu, audit restore_failed ada', mainTs.includes('validateBackupFile(parsed, currentLang)') && mainTs.includes('backup.restore_failed'));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('UI: blok Cadangan Data + peringatan kunci API (kamus i18n)', stringsTs.includes('Cadangan Data') && stringsTs.includes('Kunci API tidak ikut dicadangkan') && appTsx.includes("tr('settings.backupTitle')") && appTsx.includes("tr('settings.backupHintStrong')"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 18 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 18 LULUS.');
