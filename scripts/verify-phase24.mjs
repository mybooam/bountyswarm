/**
 * Verifikasi Fase 24 — multi-bahasa Indonesia/Inggris (UI renderer).
 *
 * - Kamus src/i18n/strings.ts dibundel esbuild: paritas kunci ID/EN,
 *   fallback EN→ID, kunci tak dikenal → kunci, interpolasi, plural.
 * - Struktural di App.tsx: tidak ada lagi literal 'id-ID', 8 judul
 *   section memakai tr(), switcher bahasa ID/EN + changeLanguage,
 *   documentElement.lang, pemanggilan helper berparam bahasa.
 * - Integrasi store: roundtrip language di settings store terkompilasi.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v24-i18n-${process.pid}.mjs`);
await build({
  entryPoints: ['src/i18n/strings.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { STRINGS, isLanguage, localeFor, t } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const idKeys = Object.keys(STRINGS.id);
const enKeys = Object.keys(STRINGS.en);
check('kamus: >200 kunci, paritas ID/EN', idKeys.length > 200 && idKeys.length === enKeys.length, `${idKeys.length} kunci`);
check('kamus: tak ada kunci ID yang hilang di EN', idKeys.every((k) => k in STRINGS.en));
check('kamus: tak ada nilai kosong', [...idKeys, ...enKeys].every((k) => STRINGS.id[k]?.trim() && STRINGS.en[k]?.trim()));
check('t(): fallback EN→ID', (() => { const saved = STRINGS.en['dashboard.title']; delete STRINGS.en['dashboard.title']; const out = t('en', 'dashboard.title') === 'Dasbor Perintah'; STRINGS.en['dashboard.title'] = saved; return out; })());
check('t(): kunci tak dikenal → kunci', t('en', 'tidak.ada.kunci') === 'tidak.ada.kunci');
check('t(): interpolasi', t('en', 'h1.saved', { u: 'bos' }).includes('for bos.'));
check('t(): plural 1 vs banyak', t('en', 'hackerone.count', { n: 1 }) === '1 report' && t('en', 'hackerone.count', { n: 5 }) === '5 reports');
check('isLanguage / localeFor', isLanguage('id') && isLanguage('en') && !isLanguage('fr') && localeFor('id') === 'id-ID' && localeFor('en') === 'en-US');

const { saveSettings, loadSettings } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v24-'));
const saved = await saveSettings(dir, { language: 'en' });
check('store: roundtrip language=en', saved.language === 'en' && (await loadSettings(dir)).language === 'en');
const bad = await saveSettings(dir, { language: 'fr' });
check('store: language tak dikenal → id', bad.language === 'id');
rmSync(dir, { recursive: true, force: true });

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check("UI: tidak ada lagi literal 'id-ID'", !appTsx.includes("'id-ID'"));
const sectionTitles = ['dashboard.title', 'team.title', 'history.title', 'hackerone.title', 'stats.title', 'weekly.title', 'schedules.title', 'settings.title'];
check('UI: 8 judul section memakai tr()', sectionTitles.every((k) => appTsx.includes(`tr('${k}')`)), `${sectionTitles.filter((k) => appTsx.includes(`tr('${k}')`)).length}/8`);
check('UI: switcher bahasa ID/EN + changeLanguage', appTsx.includes("['id', 'en'] as const") && appTsx.includes('changeLanguage') && appTsx.includes('aria-pressed') && appTsx.includes('l.toUpperCase()'));
check('UI: documentElement.lang mengikuti bahasa', appTsx.includes('document.documentElement.lang = lang'));
check('UI: helper berparam bahasa', appTsx.includes('formatUpdateStatus(updateState, lang)') && appTsx.includes('weeklySummaryMarkdown(weekly, lang)') && appTsx.includes('formatFindingCopy(detailFinding.finding, detailFinding.context, lang)') && appTsx.includes('panelThemeLabel(current, lang)') && appTsx.includes('tr(s.descriptionKey)'));
check("UI: panelThemeLabel masih dipakai (Fase 23)", appTsx.includes('panelThemeLabel'));

const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('kamus: berisi kunci Fase 18–22 (Cadangan Data, Lihat temuan, Pasang & Restart, Audit Log, Laporan HackerOne)', ['Cadangan Data', 'Lihat temuan', 'Pasang & Restart', 'Ekspor Audit Log (JSONL)', 'Laporan HackerOne', 'Impor dari HackerOne', 'Filter state', 'Buka ↗'].every((s) => stringsTs.includes(s)));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 24 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 24 LULUS.');
