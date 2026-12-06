/**
 * Verifikasi Fase 10 — mode gelap + statistik temuan.
 *
 * - Statistik: modul murni src/history/stats.ts — dibundel dengan esbuild
 *   (modul renderer, tidak masuk dist-electron) lalu diuji dengan riwayat
 *   fixture. Unit test yang sama juga tercakup di tests/finding-stats.test.ts.
 * - Tema: styles.css mendefinisikan kedua tema + settings store
 *   roundtrip pilihan tema + App menerapkan dataset.theme.
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { loadSettings, saveSettings } from '../dist-electron/electron/settingsStore.js';

const bundlePath = join(tmpdir(), `bountyswarm-v10-stats-${process.pid}.mjs`);
await build({
  entryPoints: ['src/history/stats.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { computeStats } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1) Statistik dari riwayat fixture.
const rec = (id, createdAt, target, program, titles) => ({
  id,
  createdAt,
  target,
  program,
  source: 'llm',
  steps: [],
  findings: titles.map(([title, severity]) => ({ title, severity, confidence: 'high' })),
  discarded: [],
  reportMarkdown: '# Laporan',
});
const history = [
  rec('a', 1000, '127.0.0.1', null, [['Port 22 terbuka', 'medium'], ['Header hilang', 'low']]),
  rec('b', 2000, 'example.com', 'acme', [['Port 22 terbuka', 'medium'], ['SQLi', 'critical']]),
  rec('c', 3000, 'example.com', 'acme', [['Port 22 terbuka', 'medium']]),
];
const s = computeStats(history);
check('statistik: total 3 scan / 5 temuan', s.totalScans === 3 && s.totalFindings === 5, `${s.totalScans} scan, ${s.totalFindings} temuan`);
check('statistik: severity benar', s.bySeverity.critical === 1 && s.bySeverity.medium === 3 && s.bySeverity.low === 1);
check('statistik: program acme di atas lokal', s.byProgram[0].program === 'acme' && s.byProgram[0].findings === 3);
check('statistik: temuan berulang terdeteksi', s.recurring.length === 1 && s.recurring[0].title === 'Port 22 terbuka' && s.recurring[0].scans === 3);
check('statistik: tren kronologis 3 entri', s.trend.length === 3 && s.trend[0].id === 'a' && s.trend[2].id === 'c');

// 2) Tema: CSS kedua tema + store + penerapan di App.
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('tema: CSS punya varian terang (:root) + gelap ([data-theme="dark"])', css.includes('[data-theme="dark"]') && css.includes('--bg: #f4f6f8'));
check('tema: tidak ada lagi warna gelap hardcode di input/pre', !css.includes('background: #0b0f14;'));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('tema: App menerapkan dataset.theme + matchMedia sistem', appTsx.includes('dataset.theme') && appTsx.includes('prefers-color-scheme: dark') && appTsx.includes('changeTheme'));

const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v10-settings-'));
try {
  check('tema: default sistem', (await loadSettings(dir)).theme === 'system');
  await saveSettings(dir, { theme: 'light' });
  check('tema: roundtrip terang', (await loadSettings(dir)).theme === 'light');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 10 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 10 LULUS.');
