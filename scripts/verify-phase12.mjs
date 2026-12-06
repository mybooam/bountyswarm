/**
 * Verifikasi Fase 12 — ringkasan mingguan.
 *
 * - Modul murni src/history/weeklySummary.ts (renderer-side) dibundel
 *   dengan esbuild lalu diuji dengan riwayat fixture (pola Fase 10).
 * - Ekspor memakai IPC bounty:export-report yang sudah ada (Fase 9) —
 *   tidak ada IPC baru; jalurnya sudah terverifikasi di Fase 9.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v12-weekly-${process.pid}.mjs`);
await build({
  entryPoints: ['src/history/weeklySummary.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { computeWeeklySummary, weeklySummaryMarkdown } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const rec = (id, createdAt, target, titles) => ({
  id,
  createdAt,
  target,
  program: null,
  source: 'llm',
  steps: [],
  findings: titles.map(([title, severity]) => ({ title, severity, confidence: 'high' })),
  discarded: [],
  reportMarkdown: '# Laporan',
});
const history = [
  rec('p1', NOW - 11 * DAY, '127.0.0.1', [['Port 22 terbuka', 'medium'], ['SQLi di /cari', 'critical']]),
  rec('t1', NOW - 5 * DAY, '127.0.0.1', [['Port 22 terbuka', 'medium']]),
  rec('t2', NOW - 1 * DAY, 'example.com', [['XSS di /cari', 'high']]),
];
const s = computeWeeklySummary(history, NOW);
check('ringkasan: 2 scan minggu ini / 1 minggu lalu', s.scansThisWeek === 2 && s.scansPrevWeek === 1, `${s.scansThisWeek} vs ${s.scansPrevWeek}`);
check('ringkasan: temuan 2 vs 2', s.findingsThisWeek === 2 && s.findingsPrevWeek === 2);
check('ringkasan: baru = XSS, hilang = SQLi, berulang = Port 22',
  s.newFindings.length === 1 && s.newFindings[0].title === 'XSS di /cari' &&
  s.goneFindings.length === 1 && s.goneFindings[0].title === 'SQLi di /cari' &&
  s.recurringFindings.length === 1 && s.recurringFindings[0].title === 'Port 22 terbuka');
check('ringkasan: per hari 7 baris, total scan cocok', s.scansByDay.length === 7 && s.scansByDay.reduce((n, d) => n + d.scans, 0) === 2);
const md = weeklySummaryMarkdown(s);
check('markdown: judul + bagian baru/hilang + target', md.includes('# Ringkasan Mingguan BountySwarm') && md.includes('Temuan baru (1)') && md.includes('example.com'));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 12 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 12 LULUS.');
