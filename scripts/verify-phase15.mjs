/**
 * Verifikasi Fase 15 — pencarian di riwayat.
 *
 * - Modul murni src/history/searchHistory.ts (renderer-side) dibundel
 *   dengan esbuild lalu diuji dengan riwayat fixture (pola Fase 10/12).
 * - Ekspor hasil pencarian: IPC bounty:export-history-csv menerima daftar
 *   ID (Fase 14 diperluas) — diperiksa struktural di main.ts.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v15-search-${process.pid}.mjs`);
await build({
  entryPoints: ['src/history/searchHistory.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { filterHistory, historyPrograms, EMPTY_FILTERS } = await import(pathToFileURL(bundlePath).href);
import { rmSync } from 'node:fs';
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const rec = (over) => ({
  id: 'r1',
  createdAt: 1000,
  target: '127.0.0.1',
  program: null,
  source: 'llm',
  steps: [],
  findings: [],
  discarded: [],
  reportMarkdown: '# Laporan',
  ...over,
});
const history = [
  rec({ id: 'a', target: '127.0.0.1', findings: [{ title: 'Port 22 terbuka', severity: 'medium', confidence: 'high' }] }),
  rec({ id: 'b', target: 'example.com', program: 'acme', scheduleId: 's1', findings: [{ title: 'XSS di /cari', severity: 'high', confidence: 'medium' }] }),
  rec({ id: 'c', target: 'example.com', program: 'acme', findings: [{ title: 'SQLi di /cari', severity: 'critical', confidence: 'high' }] }),
];

check('cari: tanpa filter → semua', filterHistory(history, EMPTY_FILTERS).length === 3);
check('cari: teks case-insensitive di target/judul', filterHistory(history, { ...EMPTY_FILTERS, query: 'EXAMPLE' }).length === 2);
check('cari: multi-kata AND', filterHistory(history, { ...EMPTY_FILTERS, query: 'example xss' }).map((r) => r.id).join() === 'b');
check('cari: severity critical saja', filterHistory(history, { ...EMPTY_FILTERS, severity: 'critical' }).map((r) => r.id).join() === 'c');
check('cari: program acme + terjadwal saja', filterHistory(history, { ...EMPTY_FILTERS, program: 'acme', scheduledOnly: true }).map((r) => r.id).join() === 'b');
check('program: daftar unik', historyPrograms(history).join() === '(lokal),acme');

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: input pencarian + filter severity/program + terjadwal', appTsx.includes('historyFilters') && appTsx.includes('scheduledOnly') && appTsx.includes('searchInputRef'));
check('UI: daftar yang dirender = hasil filter', appTsx.includes('filteredHistory.map'));
const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('IPC: ekspor CSV menerima daftar ID hasil pencarian', mainTs.includes('scanIds') && mainTs.includes("bounty:export-history-csv"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 15 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 15 LULUS.');
