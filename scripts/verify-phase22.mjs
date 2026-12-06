/**
 * Verifikasi Fase 22 — impor dari HackerOne.
 *
 * - Integrasi hackerone.ts dibundel esbuild; parse + paginasi diuji
 *   dengan fixture + stub fetch.
 * - Struktural: IPC impor/buka, allowlist URL laporan, metode preload,
 *   kartu Laporan HackerOne + filter state di UI, CSS .state.
 * - Integrasi store: simpan → muat kembali dari modul terkompilasi.
 * - Probe endpoint (informatif): GET me/reports tanpa auth harus 401
 *   (endpoint hidup, butuh kredensial).
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v22-h1-${process.pid}.mjs`);
await build({
  entryPoints: ['electron/integrations/hackerone.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { parseMyReportsPage, listMyReports } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const page1 = {
  data: [{ id: '1', type: 'report', attributes: { title: 'A', state: 'new', severity_rating: 'critical', created_at: '2026-12-05T00:00:00.000Z' }, relationships: { team: { data: { attributes: { handle: 'acme' } } } } }],
  links: { next: 'https://stub.local/page2' },
};
const page2 = {
  data: [{ id: '2', type: 'report', attributes: { title: 'B', state: 'resolved', severity_rating: null, created_at: '2026-12-01T00:00:00.000Z' } }],
  links: { next: null },
};
const p1 = parseMyReportsPage(page1);
check('parse: state/severity/team/next', p1.reports[0].state === 'new' && p1.reports[0].severityRating === 'critical' && p1.reports[0].teamHandle === 'acme' && p1.nextUrl === 'https://stub.local/page2');

const stubFetch = async (url) => {
  const body = String(url).includes('page2') ? page2 : page1;
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
const reports = await listMyReports({ username: 'u', token: 't' }, { fetchFn: stubFetch, baseUrl: 'https://stub.local' });
check('paginasi stub: 2 laporan, urut terbaru dulu', reports.length === 2 && reports[0].id === '1' && reports[1].id === '2');

const { saveHackerOneReports, loadHackerOneReports } = await import('../dist-electron/electron/hackeroneReportsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v22-'));
const saved = await saveHackerOneReports(dir, { importedAt: 1000, reports });
check('store: roundtrip impor', saved.reports.length === 2 && (await loadHackerOneReports(dir)).reports[0].id === '1');
rmSync(dir, { recursive: true, force: true });

const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('IPC: get/import laporan HackerOne', mainTs.includes('bounty:get-hackerone-reports') && mainTs.includes('bounty:import-hackerone-reports'));
check('main: openExternal hanya URL laporan HackerOne', mainTs.includes('bounty:open-hackerone-report') && mainTs.includes('hackerone\\.com\\/reports\\/\\d+'));
const preloadTs = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');
check('preload: get/import/open laporan', preloadTs.includes('getHackerOneReports') && preloadTs.includes('importHackerOneReports') && preloadTs.includes('openHackerOneReport'));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('UI: kartu Laporan HackerOne + filter state + Buka (kamus i18n)', stringsTs.includes('Laporan HackerOne') && stringsTs.includes('Impor dari HackerOne') && stringsTs.includes('Filter state') && stringsTs.includes('Buka ↗') && appTsx.includes("tr('hackerone.title')") && appTsx.includes("tr('hackerone.import')") && appTsx.includes("tr('hackerone.filterState')") && appTsx.includes("tr('hackerone.open')"));
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('CSS: .state badge', css.includes('.state.resolved') && css.includes('.state.new'));

try {
  const res = await fetch('https://api.hackerone.com/v1/hackers/me/reports', { signal: AbortSignal.timeout(10000) });
  console.log(`INFO  probe me/reports tanpa auth: HTTP ${res.status} (401 = endpoint hidup, butuh kredensial)`);
} catch (e) {
  console.log(`INFO  probe me/reports: tidak terjangkau dari sandbox (${e instanceof Error ? e.message : 'unknown'}) — impor nyata menunggu mesin Bos`);
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 22 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 22 LULUS.');
