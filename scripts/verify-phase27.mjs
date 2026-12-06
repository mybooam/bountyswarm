/**
 * Verifikasi Fase 27 — ekspor/impor tema (file JSON tampilan saja).
 *
 * - Modul murni src/theme/themeFile.ts dibundel esbuild: build →
 *   validate roundtrip, field hilang → default, nilai tak valid →
 *   ditolak dengan error terkumpul, tidak pernah throw, filename.
 * - Struktural: handler IPC export/import tema + event audit di
 *   main.ts, fungsi preload, UI + themeMsg di App.tsx, kunci i18n.
 * - Katalog error: kode theme.* ada di ID + EN (errors.ts).
 */
import { readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v27-theme-${process.pid}.mjs`);
await build({
  entryPoints: ['src/theme/themeFile.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { THEME_FILE_VERSION, buildThemeFile, themeFilename, validateThemeFile } = await import(pathToFileURL(bundlePath).href);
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
const built = buildThemeFile({ theme: 'dark', accent: { kind: 'custom', hex: '#123456' }, panelThemes: { history: 'dark' } });
check('build: penanda file benar', built.app === 'BountySwarm' && built.kind === 'theme' && built.version === THEME_FILE_VERSION && typeof built.exportedAt === 'string');
const rt = validateThemeFile(JSON.parse(JSON.stringify(built)));
check('roundtrip: build → validate sama', rt.ok === true && rt.ok && rt.theme.theme === 'dark' && JSON.stringify(rt.theme.accent) === JSON.stringify({ kind: 'custom', hex: '#123456' }) && JSON.stringify(rt.theme.panelThemes) === JSON.stringify({ history: 'dark' }));
const missing = validateThemeFile({ ...built, theme: {} });
check('field hilang → default', missing.ok === true && missing.ok && missing.theme.theme === 'system' && JSON.stringify(missing.theme.accent) === JSON.stringify({ kind: 'preset', preset: 'blue' }) && JSON.stringify(missing.theme.panelThemes) === JSON.stringify({}));
check('theme tak valid → ditolak', validateThemeFile({ ...built, theme: { theme: 'ungu', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } }).ok === false);
check('accent tak valid → ditolak', validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'pink' }, panelThemes: {} } }).ok === false);
check('panelThemes tak valid → ditolak', validateThemeFile({ ...built, theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: { bukanPanel: 'dark' } } }).ok === false);
check('bukan objek / app / kind / versi salah → ditolak', [null, 'x', { ...built, app: 'Lain' }, { ...built, kind: 'backup' }, { ...built, version: 99 }].every((b) => validateThemeFile(b).ok === false));
const multi = validateThemeFile({ app: 'X', kind: 'y', version: 99, exportedAt: 5, theme: {} });
check('error terkumpul (>1)', multi.ok === false && multi.errors.length >= 4, `${multi.ok ? 0 : multi.errors.length} error`);
const enErr = validateThemeFile({ ...built, theme: { theme: 'ungu', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } }, 'en');
check('pesan error mengikuti bahasa', enErr.ok === false && enErr.errors.join(' ').includes('unknown theme'));
check('tidak pernah throw', [undefined, null, 42, { theme: 'x' }].every((b) => { try { validateThemeFile(b); return true; } catch { return false; } }));
check('filename: bountyswarm-theme-YYYY-MM-DD.json', themeFilename(new Date('2026-12-06T10:00:00Z')) === 'bountyswarm-theme-2026-12-06.json');

// 2) Katalog error theme.* lengkap ID+EN.
const errBundle = join(tmpdir(), `bountyswarm-v27-errors-${process.pid}.mjs`);
await build({ entryPoints: ['src/i18n/errors.ts'], bundle: true, format: 'esm', outfile: errBundle, logLevel: 'silent' });
const { ERROR_STRINGS } = await import(pathToFileURL(errBundle).href);
rmSync(errBundle, { force: true });
const themeCodes = ['theme.notObject', 'theme.wrongApp', 'theme.wrongKind', 'theme.unsupportedVersion', 'theme.invalidExportedAt', 'theme.invalidTheme', 'theme.invalidAccent', 'theme.invalidPanelThemes', 'theme.invalidJson'];
check('errors: 9 kode theme.* lengkap ID+EN', themeCodes.every((c) => ERROR_STRINGS.id[c] && ERROR_STRINGS.en[c]));

// 3) Struktural main.ts + preload + App.tsx.
const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('main: handler export/import tema', mainTs.includes("ipc('bounty:export-theme'") && mainTs.includes("ipc('bounty:import-theme'"));
check('main: audit theme.exported/imported/import_failed', mainTs.includes("audit('theme.exported'") && mainTs.includes("audit('theme.imported'") && mainTs.includes("audit('theme.import_failed'"));
check('main: impor atomic via saveSettings', mainTs.includes('validateThemeFile(parsed, currentLang)') && mainTs.includes('theme: theme.theme'));
const preloadTs = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf-8');
check('preload: exportTheme + importTheme', preloadTs.includes('exportTheme(): Promise') && preloadTs.includes('importTheme(): Promise') && preloadTs.includes("ipcRenderer.invoke('bounty:export-theme')") && preloadTs.includes("ipcRenderer.invoke('bounty:import-theme')"));
const auditTs = readFileSync(new URL('../src/security/auditLog.ts', import.meta.url), 'utf-8');
check('audit: event theme.* terdaftar', auditTs.includes("'theme.exported'") && auditTs.includes("'theme.imported'") && auditTs.includes("'theme.import_failed'"));
const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: fungsi exportTheme + importTheme + themeMsg', appTsx.includes('async function exportTheme()') && appTsx.includes('async function importTheme()') && appTsx.includes('themeMsg'));
check('UI: tombol + judul + hint lewat kamus i18n', appTsx.includes("tr('settings.themeFileTitle')") && appTsx.includes("tr('settings.themeFileHint')") && appTsx.includes("tr('settings.themeFileExport')") && appTsx.includes("tr('settings.themeFileImport')"));
check('UI: impor terapkan settings langsung', appTsx.includes('if (res.settings) setSettings(res.settings)'));

// 4) Kamus i18n: kunci themeFile ada di ID + EN.
const i18nBundle = join(tmpdir(), `bountyswarm-v27-i18n-${process.pid}.mjs`);
await build({ entryPoints: ['src/i18n/strings.ts'], bundle: true, format: 'esm', outfile: i18nBundle, logLevel: 'silent' });
const { STRINGS } = await import(pathToFileURL(i18nBundle).href);
rmSync(i18nBundle, { force: true });
const themeKeys = ['settings.themeFileTitle', 'settings.themeFileHint', 'settings.themeFileExport', 'settings.themeFileImport', 'settings.themeFileExporting', 'settings.themeFileSelecting', 'settings.themeFileExported', 'settings.themeFileImported', 'settings.themeFileImportFailed', 'dialog.exportTheme', 'dialog.importTheme', 'error.exportTheme', 'error.importTheme'];
check('i18n: kunci themeFile lengkap ID+EN', themeKeys.every((k) => STRINGS.id[k] && STRINGS.en[k]), `${themeKeys.length} kunci`);

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 27 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 27 LULUS.');
