/**
 * Verifikasi Fase 30 — deteksi prefers-contrast OS (kontras tinggi tri-state).
 *
 * - Matriks resolveHighContrast: auto mengikuti OS, on selalu nyala,
 *   off selalu mati; validateHighContrast + migrasi boolean lama.
 * - Migrasi settings store + backup + file tema (boolean lama diterima).
 * - Renderer: matchMedia('(prefers-contrast: more)') + listener change
 *   + resolve di effect tema; UI radio 3 pilihan + status efektif.
 * - Kunci i18n baru lengkap ID+EN.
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

async function bundle(entry) {
  const out = join(tmpdir(), `bountyswarm-v30-${entry.replace(/[^a-z0-9]/gi, '-')}-${process.pid}.mjs`);
  await build({ entryPoints: [entry], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' });
  const mod = await import(pathToFileURL(out).href);
  rmSync(out, { force: true });
  return mod;
}

// 1) Modul murni highContrast: matriks resolve + validasi/migrasi.
const hc = await bundle('src/ui/highContrast.ts');
const { resolveHighContrast, validateHighContrast, HIGH_CONTRAST_CHOICES } = hc;
check('resolve: auto mengikuti OS', resolveHighContrast('auto', true) === true && resolveHighContrast('auto', false) === false);
check('resolve: on selalu nyala, off selalu mati', resolveHighContrast('on', false) === true && resolveHighContrast('off', true) === false);
check('validate: tri-state lolos', HIGH_CONTRAST_CHOICES.length === 3 && ['auto', 'on', 'off'].every((c) => validateHighContrast(c) === c));
check('validate: migrasi boolean true → on, false → auto', validateHighContrast(true) === 'on' && validateHighContrast(false) === 'auto');
check('validate: nilai lain → auto', validateHighContrast('ya') === 'auto' && validateHighContrast(1) === 'auto' && validateHighContrast(null) === 'auto');

// 2) Settings store: default + roundtrip + migrasi.
const { saveSettings, loadSettings } = await import('../dist-electron/electron/settingsStore.js');
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v30-'));
try {
  check('store: default highContrast auto', (await loadSettings(dir)).highContrast === 'auto');
  await saveSettings(dir, { highContrast: 'off' });
  check('store: roundtrip highContrast off', (await loadSettings(dir)).highContrast === 'off');
  check('store: migrasi boolean true → on', (await saveSettings(dir, { highContrast: true })).highContrast === 'on');
  check('store: migrasi boolean false → auto', (await saveSettings(dir, { highContrast: false })).highContrast === 'auto');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 3) File tema: tri-state + migrasi boolean + hilang → auto + ditolak.
const tf = await bundle('src/theme/themeFile.ts');
const { buildThemeFile, validateThemeFile } = tf;
const built = buildThemeFile({ theme: 'dark', accent: { kind: 'preset', preset: 'teal' }, panelThemes: {}, highContrast: 'off', fontSize: 'medium' });
const rt = validateThemeFile(JSON.parse(JSON.stringify(built)));
check('themeFile: roundtrip highContrast off', rt.ok === true && rt.ok && rt.theme.highContrast === 'off');
const missing = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } });
check('themeFile: hilang → auto', missing.ok === true && missing.ok && missing.theme.highContrast === 'auto');
const migOn = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: true } });
const migAuto = validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: false } });
check('themeFile: boolean lama dimigrasikan', migOn.ok === true && migOn.ok && migOn.theme.highContrast === 'on' && migAuto.ok === true && migAuto.ok && migAuto.theme.highContrast === 'auto');
check('themeFile: nilai lain → ditolak', validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: 'ya' } }).ok === false);

// 4) Backup: migrasi boolean lama + hilang → auto.
const bk = await bundle('src/backup/backup.ts');
const { validateBackupFile } = bk;
const validParts = () => ({
  scope: { programs: [] },
  scans: [],
  schedules: [],
  settings: { notificationsEnabled: true, theme: 'system', focusMode: false, updatesEnabled: true, panelThemes: {}, language: 'id', accent: { kind: 'preset', preset: 'blue' }, highContrast: 'auto', fontSize: 'medium' },
  auditLog: [],
});
const validBackup = () => ({ app: 'BountySwarm', version: 1, exportedAt: Date.now(), ...validParts() });
const bOn = validateBackupFile({ ...validBackup(), settings: { ...validParts().settings, highContrast: true } });
const bAuto = validateBackupFile({ ...validBackup(), settings: { ...validParts().settings, highContrast: false } });
check('backup: boolean lama dimigrasikan', bOn.ok === true && bOn.ok && bOn.backup.settings.highContrast === 'on' && bAuto.ok === true && bAuto.ok && bAuto.backup.settings.highContrast === 'auto');
const bMissing = validateBackupFile({ ...validBackup(), settings: { ...validParts().settings, highContrast: undefined } });
check('backup: hilang → auto', bMissing.ok === true && bMissing.ok && bMissing.backup.settings.highContrast === 'auto');

// 5) Renderer: deteksi OS + resolve di effect + UI radio + status.
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check("UI: matchMedia('(prefers-contrast: more)') + listener change", appTsx.includes("window.matchMedia('(prefers-contrast: more)')") && appTsx.includes("mq.addEventListener('change', onChange)") && appTsx.includes('osContrastMore'));
check('UI: effect tema memakai resolveHighContrast', appTsx.includes('resolveHighContrast(settings.highContrast, osContrastMore)'));
check('UI: changeHighContrast + radio 3 pilihan + status efektif', appTsx.includes('async function changeHighContrast') && appTsx.includes('HIGH_CONTRAST_CHOICES.map') && appTsx.includes('hcStatusKey') && appTsx.includes('name="highContrast"'));
check('UI: checkbox lama sudah tidak ada', !appTsx.includes('toggleHighContrast') && !appTsx.includes("tr('settings.highContrastLabel')"));

// 6) i18n: kunci baru lengkap ID+EN.
const { STRINGS } = await bundle('src/i18n/strings.ts');
const keys = ['settings.highContrastTitle', 'settings.highContrastAuto', 'settings.highContrastOn', 'settings.highContrastOff', 'settings.highContrastStatusActiveAuto', 'settings.highContrastStatusActiveOn', 'settings.highContrastStatusOff'];
check('i18n: 7 kunci highContrast lengkap ID+EN', keys.every((k) => STRINGS.id[k] && STRINGS.en[k]));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 30 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 30 LULUS.');
