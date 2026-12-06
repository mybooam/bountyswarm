/**
 * Verifikasi Fase 26 — tema kustom (warna aksen).
 *
 * - Modul murni src/ui/accentColors.ts dibundel esbuild: 6 preset,
 *   resolve per preset + kustom (lightenHex), validateAccent.
 * - CSS: --accent memakai var(--accent-custom[, -dark]) dengan
 *   fallback nilai lama persis (#0b5fff / #2f81f7); tidak ada hex
 *   aksen baru yang di-hardcode di styles.css.
 * - Settings store: roundtrip accent (preset + kustom), default biru.
 * - App.tsx: effect menerapkan --accent-custom[-dark] (hapus bila
 *   default), UI pemilih aksen (6 swatch + input color + reset)
 *   di bagian Tampilan, label lewat kamus i18n.
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v26-accent-${process.pid}.mjs`);
await build({
  entryPoints: ['src/ui/accentColors.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { ACCENT_PRESETS, DEFAULT_ACCENT, isDefaultAccent, lightenHex, resolveAccent, validateAccent } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1) Modul murni.
check('preset: 6 preset valid', ACCENT_PRESETS.length === 6 && ACCENT_PRESETS.every((p) => /^#[0-9a-f]{6}$/.test(p.light) && /^#[0-9a-f]{6}$/.test(p.dark)));
check('preset: biru adalah default lama', JSON.stringify(resolveAccent(DEFAULT_ACCENT)) === JSON.stringify({ light: '#0b5fff', dark: '#2f81f7' }));
check('lightenHex: hitam→abu, putih tetap', lightenHex('#000000', 0.3) === '#4d4d4d' && lightenHex('#ffffff', 0.3) === '#ffffff');
check('resolve: kustom menurunkan varian gelap', resolveAccent({ kind: 'custom', hex: '#123456' }).dark === '#597189');
check('validate: tak valid → default', JSON.stringify(validateAccent({ kind: 'preset', preset: 'pink' })) === JSON.stringify(DEFAULT_ACCENT) && JSON.stringify(validateAccent({ kind: 'custom', hex: 'xx' })) === JSON.stringify(DEFAULT_ACCENT));
check('isDefaultAccent: hanya biru', isDefaultAccent(DEFAULT_ACCENT) && !isDefaultAccent({ kind: 'preset', preset: 'red' }));

// 2) CSS: var kustom + fallback lama, tanpa hardcode hex baru.
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('CSS: --accent memakai var + fallback lama', css.includes('--accent: var(--accent-custom, #0b5fff)') && css.includes('--accent: var(--accent-custom-dark, #2f81f7)'));
check('CSS: tak ada hex aksen baru di-hardcode', !['#1a7f37', '#8250df', '#bc4c00', '#0f766e'].some((h) => css.includes(`--accent: ${h}`)));
check('CSS: .accent-swatch + .accent-row ada', css.includes('.accent-swatch') && css.includes('.accent-row'));

// 3) Settings store roundtrip.
const { loadSettings, saveSettings, DEFAULT_SETTINGS } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v26-'));
try {
  check('store: default accent preset biru', JSON.stringify(DEFAULT_SETTINGS.accent) === JSON.stringify({ kind: 'preset', preset: 'blue' }));
  await saveSettings(dir, { accent: { kind: 'preset', preset: 'purple' } });
  check('store: roundtrip preset', JSON.stringify((await loadSettings(dir)).accent) === JSON.stringify({ kind: 'preset', preset: 'purple' }));
  await saveSettings(dir, { accent: { kind: 'custom', hex: '#FF8800' } });
  check('store: roundtrip kustom (lowercase)', JSON.stringify((await loadSettings(dir)).accent) === JSON.stringify({ kind: 'custom', hex: '#ff8800' }));
  await saveSettings(dir, { accent: { kind: 'preset', preset: 'pink' } });
  check('store: preset tak dikenal → default', JSON.stringify((await loadSettings(dir)).accent) === JSON.stringify({ kind: 'preset', preset: 'blue' }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 4) App.tsx: effect + UI pemilih aksen.
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: effect menerapkan --accent-custom[-dark]', appTsx.includes("setProperty('--accent-custom'") && appTsx.includes("setProperty('--accent-custom-dark'") && appTsx.includes("removeProperty('--accent-custom')"));
check('UI: changeAccent tersimpan via saveSettings', appTsx.includes('changeAccent') && appTsx.includes('accent:'));
check('UI: 6 swatch preset + input color + reset', appTsx.includes('ACCENT_PRESETS.map') && appTsx.includes('type="color"') && appTsx.includes("tr('settings.accentReset')"));
check('UI: label aksen lewat kamus i18n', appTsx.includes("tr('settings.accentTitle')") && appTsx.includes("tr('settings.accentCustom')") && appTsx.includes("tr('settings.accentCurrent'"));

// 5) Kamus i18n: kunci aksen ada di ID + EN.
const { STRINGS } = await import('../dist-electron/electron/settingsStore.js').then(async () => {
  const b = join(tmpdir(), `bountyswarm-v26-i18n-${process.pid}.mjs`);
  await build({ entryPoints: ['src/i18n/strings.ts'], bundle: true, format: 'esm', outfile: b, logLevel: 'silent' });
  const m = await import(pathToFileURL(b).href);
  rmSync(b, { force: true });
  return m;
});
const accentKeys = ['settings.accentTitle', 'settings.accentCustom', 'settings.accentReset', 'settings.accentCurrent', ...ACCENT_PRESETS.map((p) => `accent.preset.${p.id}`)];
check('i18n: kunci aksen lengkap ID+EN', accentKeys.every((k) => STRINGS.id[k] && STRINGS.en[k]));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 26 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 26 LULUS.');
