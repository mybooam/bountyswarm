/**
 * Verifikasi Fase 28 — mode kontras tinggi (aksesibilitas).
 *
 * - Rasio kontras WCAG AA: modul murni src/ui/highContrast.ts
 *   dibundel esbuild; semua pasangan teks/latar di kedua varian HC
 *   harus ≥ 4.5 (teks normal), termasuk teks tombol di atas aksen.
 * - Paritas: nilai hex di CSS harus sama persis dengan palet modul.
 * - Struktural CSS: aturan HC terang + gelap + panel, --accent HC
 *   menimpa aksen kustom, border 2px, outline fokus, tombol HC
 *   gelap berteks hitam; tema normal tidak berubah.
 * - Settings roundtrip + file tema membawa highContrast; UI +
 *   kunci i18n.
 */
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const hcBundle = join(tmpdir(), `bountyswarm-v28-hc-${process.pid}.mjs`);
await build({ entryPoints: ['src/ui/highContrast.ts'], bundle: true, format: 'esm', outfile: hcBundle, logLevel: 'silent' });
const { HIGH_CONTRAST_LIGHT, HIGH_CONTRAST_DARK, contrastRatio, meetsWcagAa } = await import(pathToFileURL(hcBundle).href);
rmSync(hcBundle, { force: true });

// 1) Rasio kontras WCAG AA untuk kedua varian.
const pairs = (p) => [
  [p.text, p.bg], [p.muted, p.bg], [p.accent, p.bg], [p.green, p.bg], [p.amber, p.bg], [p.danger, p.bg],
  [p.text, p.card], [p.muted, p.card], [p.text, p.surface], [p.muted, p.surface], [p.text, p.warnBg],
];
for (const [name, p] of [['terang', HIGH_CONTRAST_LIGHT], ['gelap', HIGH_CONTRAST_DARK]]) {
  const ratios = pairs(p).map(([fg, bg]) => contrastRatio(fg, bg));
  const min = Math.min(...ratios);
  check(`rasio: HC ${name} semua pasangan teks/latar ≥ 4.5`, ratios.every((r) => r >= 4.5), `min ${min.toFixed(2)}:1`);
}
check('rasio: tombol putih di atas aksen terang ≥ 4.5', meetsWcagAa('#ffffff', HIGH_CONTRAST_LIGHT.accent), `${contrastRatio('#ffffff', HIGH_CONTRAST_LIGHT.accent).toFixed(2)}:1`);
check('rasio: tombol hitam di atas aksen gelap ≥ 4.5', meetsWcagAa('#000000', HIGH_CONTRAST_DARK.accent), `${contrastRatio('#000000', HIGH_CONTRAST_DARK.accent).toFixed(2)}:1`);
check('rasio: tombol putih di atas aksen gelap GAGAL (< 4.5) — alasan teks hitam', !meetsWcagAa('#ffffff', HIGH_CONTRAST_DARK.accent), `${contrastRatio('#ffffff', HIGH_CONTRAST_DARK.accent).toFixed(2)}:1`);

// 2) Paritas CSS ↔ modul + aturan struktural.
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
const varName = { bg: '--bg', card: '--card', surface: '--surface', border: '--border', text: '--text', muted: '--muted', accent: '--accent', green: '--green', amber: '--amber', danger: '--danger', warnBg: '--warn-bg', warnBorder: '--warn-border' };
function block(selector) {
  const m = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
}
const lightBlock = block('[data-contrast="high"]');
const darkBlock = block('[data-theme="dark"][data-contrast="high"]');
const panelDarkBlock = block('[data-contrast="high"] [data-theme="dark"]');
const panelLightBlock = block('[data-contrast="high"] [data-theme="light"]');
function parity(palette, blk) {
  return Object.entries(palette).every(([k, v]) => blk.includes(`${varName[k]}: ${v}`));
}
check('CSS: aturan HC terang ada + paritas dengan modul', lightBlock.length > 0 && parity(HIGH_CONTRAST_LIGHT, lightBlock));
check('CSS: aturan HC gelap (root) ada + paritas dengan modul', darkBlock.length > 0 && parity(HIGH_CONTRAST_DARK, darkBlock));
check('CSS: panel gelap + panel terang ikut HC', panelDarkBlock.length > 0 && parity(HIGH_CONTRAST_DARK, panelDarkBlock) && panelLightBlock.length > 0 && parity(HIGH_CONTRAST_LIGHT, panelLightBlock));
check('CSS: --accent HC ditetapkan langsung (menang atas aksen kustom)', lightBlock.includes('--accent: #003fa3') && darkBlock.includes('--accent: #7ab8ff') && !lightBlock.includes('var(--accent-custom'));
check('CSS: border 2px + outline fokus 3px di HC', css.includes('[data-contrast="high"] :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }') && css.includes('border-width: 2px'));
check('CSS: tombol HC gelap berteks hitam', css.includes('[data-theme="dark"][data-contrast="high"] button') && css.includes('color: #000000'));
check('CSS: tema normal tidak berubah', css.includes('--bg: #f4f6f8') && css.includes('--bg: #0b0f14') && css.includes('--accent: var(--accent-custom, #0b5fff)'));

// 3) Settings store roundtrip.
const { saveSettings, loadSettings } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v28-'));
try {
  check('store: default highContrast auto (Fase 30)', (await loadSettings(dir)).highContrast === 'auto');
  await saveSettings(dir, { highContrast: 'on' });
  check('store: roundtrip highContrast on', (await loadSettings(dir)).highContrast === 'on');
  check('store: migrasi boolean true → on', (await saveSettings(dir, { highContrast: true })).highContrast === 'on');
  check('store: migrasi boolean false → auto', (await saveSettings(dir, { highContrast: false })).highContrast === 'auto');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 4) File tema membawa highContrast.
const tfBundle = join(tmpdir(), `bountyswarm-v28-theme-${process.pid}.mjs`);
await build({ entryPoints: ['src/theme/themeFile.ts'], bundle: true, format: 'esm', outfile: tfBundle, logLevel: 'silent' });
const { buildThemeFile, validateThemeFile } = await import(pathToFileURL(tfBundle).href);
rmSync(tfBundle, { force: true });
const built = buildThemeFile({ theme: 'dark', accent: { kind: 'preset', preset: 'teal' }, panelThemes: {}, highContrast: 'on' });
const rt = validateThemeFile(JSON.parse(JSON.stringify(built)));
check('themeFile: roundtrip highContrast on', rt.ok === true && rt.ok && rt.theme.highContrast === 'on');
check('themeFile: hilang → auto (file lama)', (() => { const r = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } }); return r.ok === true && r.ok && r.theme.highContrast === 'auto'; })());
check('themeFile: boolean lama dimigrasikan (true → on, false → auto)', (() => {
  const rOn = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: true } });
  const rAuto = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: false } });
  return rOn.ok === true && rOn.ok && rOn.theme.highContrast === 'on' && rAuto.ok === true && rAuto.ok && rAuto.theme.highContrast === 'auto';
})());
check('themeFile: bukan tri-state/boolean → ditolak', validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: 'ya' } }).ok === false);
const errorsTs = readFileSync(new URL('../src/i18n/errors.ts', import.meta.url), 'utf-8');
check('errors: kode theme.invalidHighContrast ID+EN', errorsTs.includes("'theme.invalidHighContrast'") && errorsTs.includes('highContrast tidak valid') && errorsTs.includes('invalid highContrast'));

// 5) UI + i18n.
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: dataset.contrast diatur/dihapus di effect tema', appTsx.includes("dataset.contrast = 'high'") && appTsx.includes('delete document.documentElement.dataset.contrast'));
check('UI: changeHighContrast + radio 3 pilihan + status efektif', appTsx.includes('async function changeHighContrast') && appTsx.includes('HIGH_CONTRAST_CHOICES.map') && appTsx.includes('hcStatusKey'));
check('UI: label + status lewat kamus i18n', appTsx.includes("tr('settings.highContrastTitle')") && appTsx.includes("tr(hcStatusKey)"));
const i18nBundle = join(tmpdir(), `bountyswarm-v28-i18n-${process.pid}.mjs`);
await build({ entryPoints: ['src/i18n/strings.ts'], bundle: true, format: 'esm', outfile: i18nBundle, logLevel: 'silent' });
const { STRINGS } = await import(pathToFileURL(i18nBundle).href);
rmSync(i18nBundle, { force: true });
check('i18n: kunci highContrast lengkap ID+EN', ['settings.highContrastTitle', 'settings.highContrastAuto', 'settings.highContrastOn', 'settings.highContrastOff', 'settings.highContrastStatusActiveAuto', 'settings.highContrastStatusActiveOn', 'settings.highContrastStatusOff'].every((k) => STRINGS.id[k] && STRINGS.en[k]));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 28 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 28 LULUS.');
