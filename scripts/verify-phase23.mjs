/**
 * Verifikasi Fase 23 — mode terang/gelap per-panel.
 *
 * - Modul murni src/ui/panelThemes.ts dibundel esbuild.
 * - Struktural: panelThemes di settings store + preload, 8 section
 *   dengan data-theme + tombol tema, CSS .card-head, dan selektor
 *   [data-theme="dark"] yang berlaku untuk elemen apa pun (bukan
 *   hanya <html>) — itu yang membuat tema per-section bekerja.
 * - Integrasi store: roundtrip panelThemes dari modul terkompilasi.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v23-panel-${process.pid}.mjs`);
await build({
  entryPoints: ['src/ui/panelThemes.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { cyclePanelTheme, resolvePanelTheme, validatePanelThemes, PANEL_IDS } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

check('putaran: inherit→dark→light→inherit', cyclePanelTheme('inherit') === 'dark' && cyclePanelTheme('dark') === 'light' && cyclePanelTheme('light') === 'inherit');
check('resolve: inherit→null, dark→dark', resolvePanelTheme({}, 'history') === null && resolvePanelTheme({ history: 'dark' }, 'history') === 'dark');
check('validate: saring panel/nilai tak dikenal', JSON.stringify(validatePanelThemes({ history: 'dark', x: 'dark', stats: 'ungu' })) === JSON.stringify({ history: 'dark' }));
check('8 panel dikenal', PANEL_IDS.length === 8);

const { saveSettings, loadSettings } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v23-'));
const saved = await saveSettings(dir, { panelThemes: { history: 'dark', settings: 'light' } });
check('store: roundtrip panelThemes', JSON.stringify(saved.panelThemes) === JSON.stringify({ history: 'dark', settings: 'light' }) && JSON.stringify((await loadSettings(dir)).panelThemes) === JSON.stringify({ history: 'dark', settings: 'light' }));
rmSync(dir, { recursive: true, force: true });

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const dataThemeCount = (appTsx.match(/data-theme=\{resolvePanelTheme/g) || []).length;
const headCount = (appTsx.match(/className="card-head"/g) || []).length;
const btnCount = (appTsx.match(/panelThemeButton\('/g) || []).length;
check('UI: 8 section pakai data-theme per-panel', dataThemeCount === 8, `${dataThemeCount}/8`);
check('UI: 8 header kartu (card-head) + tombol tema', headCount === 8 && btnCount === 8, `${headCount} head, ${btnCount} tombol`);
check('UI: helper putar tema + label', appTsx.includes('cyclePanelThemeSetting') && appTsx.includes('panelThemeLabel'));
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('CSS: [data-theme="dark"] berlaku untuk elemen apa pun', css.includes('[data-theme="dark"] {') && !css.includes('html[data-theme="dark"]'));
check('CSS: .card-head + .panel-theme', css.includes('.card-head') && css.includes('.panel-theme'));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 23 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 23 LULUS.');
