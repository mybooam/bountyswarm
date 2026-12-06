/**
 * Verifikasi Fase 21 — ekspor audit log.
 *
 * - Modul murni src/security/auditExport.ts dibundel esbuild.
 * - Struktural: IPC info/ekspor + audit event di main.ts, metode
 *   preload, blok Audit Log di UI.
 * - Integrasi store: tulis 3 baris audit via backupStore terkompilasi
 *   → baca kembali → CSV hasil bundel punya header + 3 baris.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v21-audit-${process.pid}.mjs`);
await build({
  entryPoints: ['src/security/auditExport.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { auditLogToCsv, auditLogToJsonl, auditLogFilename, auditLogInfo } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const lines = [
  { ts: '2026-12-06T00:00:00.000Z', event: 'app.start', detail: { version: '0.1.0' } },
  { ts: '2026-12-06T00:01:00.000Z', event: 'tool.run', detail: { tool: 'run_nmap', note: 'a,b "c"' } },
];
const jsonl = auditLogToJsonl(lines);
check('JSONL: 2 baris, parse kembali utuh', jsonl.trim().split('\n').length === 2 && JSON.parse(jsonl.trim().split('\n')[1]).event === 'tool.run');
const csv = auditLogToCsv(lines);
const csvRows = csv.trim().split('\n');
const csvDetailField = csvRows[2].slice(csvRows[2].indexOf(',', csvRows[2].indexOf(',') + 1) + 1);
const csvDetail = JSON.parse(csvDetailField.slice(1, -1).replace(/""/g, '"'));
check('CSV: header + 2 baris, detail roundtrip', csvRows[0] === 'ts,event,detail' && csvDetail.note === 'a,b "c"');
check('nama file per format', auditLogFilename(new Date(2026, 11, 6), 'jsonl') === 'bountyswarm-audit-2026-12-06.jsonl' && auditLogFilename(new Date(2026, 11, 6), 'csv') === 'bountyswarm-audit-2026-12-06.csv');
check('info: jumlah + rentang', JSON.stringify(auditLogInfo(lines)) === JSON.stringify({ lines: 2, firstTs: '2026-12-06T00:00:00.000Z', lastTs: '2026-12-06T00:01:00.000Z' }));

// Integrasi store (modul terkompilasi dari build main).
const { appendAuditLines, readAuditLog } = await import('../dist-electron/electron/backupStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v21-'));
await appendAuditLines(dir, lines);
const read = await readAuditLog(dir);
check('store: 2 baris fixture → baca kembali', read.parsed.length === 2, `${read.parsed.length} baris`);
check('store → CSV: header + 2 baris', auditLogToCsv(read.parsed).trim().split('\n').length === 3);
rmSync(dir, { recursive: true, force: true });

const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('IPC: bounty:get-audit-log-info + bounty:export-audit-log', mainTs.includes('bounty:get-audit-log-info') && mainTs.includes('bounty:export-audit-log'));
check('main: audit event audit.exported', mainTs.includes("audit('audit.exported'"));
const preloadTs = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');
check('preload: getAuditLogInfo + exportAuditLog', preloadTs.includes('getAuditLogInfo') && preloadTs.includes('exportAuditLog'));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('UI: blok Audit Log + 2 tombol ekspor (kamus i18n)', stringsTs.includes('Audit Log') && stringsTs.includes('Ekspor Audit Log (JSONL)') && stringsTs.includes('Ekspor Audit Log (CSV)') && appTsx.includes("tr('settings.auditTitle')") && appTsx.includes("tr('settings.auditExportJsonl')") && appTsx.includes("tr('settings.auditExportCsv')"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 21 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 21 LULUS.');
