/**
 * Verifikasi Fase 29 — ukuran font aplikasi.
 *
 * - Modul murni src/ui/fontSize.ts dibundel esbuild.
 * - styles.css: TIDAK BOLEH ada lagi `font-size: ...px` (semua sudah
 *   rem berbasis 16); konversi nilai kunci diperiksa satu per satu.
 *   PENGECUALIAN yang sah: src/reports/markdownToHtml.ts masih memakai
 *   px — itu dokumen cetak terpisah untuk ekspor PDF, bukan UI aplikasi,
 *   dan tidak terpengaruh font-size root jendela utama (dicatat, bukan
 *   kegagalan).
 * - Store roundtrip fontSize; file tema membawa fontSize; UI radio
 *   group + effect; kunci i18n ID+EN.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v29-font-${process.pid}.mjs`);
await build({
  entryPoints: ['src/ui/fontSize.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { FONT_SIZE_CHOICES, FONT_SIZE_LABEL_KEYS, resolveFontSize, validateFontSize } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

check('4 preset: 14/16/18/20', resolveFontSize('small') === 14 && resolveFontSize('medium') === 16 && resolveFontSize('large') === 18 && resolveFontSize('xlarge') === 20);
check('validate: tak dikenal/bukan string → medium', validateFontSize('huge') === 'medium' && validateFontSize(18) === 'medium' && validateFontSize(null) === 'medium' && validateFontSize('large') === 'large');
check('label keys: 4 pilihan terpetakan', FONT_SIZE_CHOICES.every((c) => typeof FONT_SIZE_LABEL_KEYS[c] === 'string' && FONT_SIZE_LABEL_KEYS[c].startsWith('settings.fontSize')));

const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
const pxLeft = css.match(/font-size:\s*[0-9.]+px/g) || [];
check('CSS: tidak ada lagi font-size px', pxLeft.length === 0, pxLeft.length === 0 ? '0 sisa' : pxLeft.join(', '));
check('CSS: h1 1.75rem, h2 1rem', css.includes('font-size: 1.75rem') && css.includes('font-size: 1rem'));
check('CSS: hint 0.8125rem, badge 0.75rem', css.includes('.sub, .hint, .note { color: var(--muted); font-size: 0.8125rem; }') && css.includes('font-size: 0.75rem'));
check('CSS: severity 0.6875rem, args 0.875rem', css.includes('.severity { font-size: 0.6875rem;') && css.includes('.args { margin: 10px 0; padding-left: 18px; font-size: 0.875rem; }'));
check('CSS: padding/margin/border tetap px (tidak ikut skala)', css.includes('padding: 6px 12px') && css.includes('border-radius: 12px'));
console.log('INFO  markdownToHtml.ts (dokumen cetak PDF, bukan UI aplikasi) sengaja tetap memakai px — bukan kegagalan.');

const { saveSettings, loadSettings } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v29-'));
const saved = await saveSettings(dir, { fontSize: 'large' });
check('store: roundtrip fontSize large', saved.fontSize === 'large' && (await loadSettings(dir)).fontSize === 'large');
check('store: fontSize tak valid → medium', (await saveSettings(dir, { fontSize: 'huge' })).fontSize === 'medium');
rmSync(dir, { recursive: true, force: true });

const tfBundle = join(tmpdir(), `bountyswarm-v29-theme-${process.pid}.mjs`);
await build({ entryPoints: ['src/theme/themeFile.ts'], bundle: true, format: 'esm', outfile: tfBundle, logLevel: 'silent' });
const { buildThemeFile, validateThemeFile } = await import(pathToFileURL(tfBundle).href);
rmSync(tfBundle, { force: true });
const built = buildThemeFile({ theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, fontSize: 'xlarge' });
check('themeFile: membawa fontSize xlarge', built.theme.fontSize === 'xlarge');
const rt = validateThemeFile(JSON.parse(JSON.stringify(built)));
check('themeFile: roundtrip fontSize', rt.ok === true && rt.ok && rt.theme.fontSize === 'xlarge');
check('themeFile: hilang → medium (file lama)', validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } }).ok === true);
const bad = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, fontSize: 'huge' } }, 'en');
check('themeFile: fontSize tak valid → ditolak (EN)', bad.ok === false && !bad.ok && bad.errors.join(' ').includes('fontSize'));
const errorsTs = readFileSync(new URL('../src/i18n/errors.ts', import.meta.url), 'utf-8');
check('errors: kode theme.invalidFontSize ID+EN', errorsTs.includes("'theme.invalidFontSize'") && errorsTs.includes('fontSize tidak valid') && errorsTs.includes('invalid fontSize'));

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: effect mengatur root fontSize', appTsx.includes("document.documentElement.style.fontSize = `${resolveFontSize(settings.fontSize)}px`"));
check('UI: changeFontSize + radio group fontSize', appTsx.includes('changeFontSize') && appTsx.includes('name="fontSize"') && appTsx.includes('FONT_SIZE_CHOICES.map'));
check('UI: judul + label lewat i18n', appTsx.includes("tr('settings.fontSizeTitle')") && appTsx.includes('FONT_SIZE_LABEL_KEYS[value]'));
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
const keys = ['settings.fontSizeTitle', 'settings.fontSizeSmall', 'settings.fontSizeMedium', 'settings.fontSizeLarge', 'settings.fontSizeXlarge'];
check('i18n: 5 kunci fontSize ID+EN', keys.every((k) => (stringsTs.match(new RegExp(`'${k}':`, 'g')) || []).length === 2), `${keys.length} kunci × 2 bahasa`);
const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('main: impor tema menggabungkan fontSize', mainTs.includes("fontSize: theme.fontSize ?? 'medium'"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 29 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 29 LULUS.');
