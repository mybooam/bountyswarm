/**
 * Verifikasi Fase 16 — mode fokus (sembunyikan panel).
 *
 * - settingsStore (main-side, dikompilasi ke dist-electron): default
 *   focusMode false + roundtrip simpan/muat di direktori temp.
 * - Struktural di App.tsx: tombol header + bar mode fokus + Esc keluar +
 *   5 panel sekunder dibungkus kondisional + pintasan di shortcuts.ts.
 * - Sejak Fase 24 judul UI lewat kamus i18n (tr('…')) — skrip ini memeriksa
 *   kunci tr() di App.tsx + nilai Indonesianya di src/i18n/strings.ts,
 *   bukan literal di App.tsx (pola yang sama dipakai verify-phase19).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../dist-electron/electron/settingsStore.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v16-'));
check('settings: default focusMode false', DEFAULT_SETTINGS.focusMode === false);
const saved = await saveSettings(dir, { notificationsEnabled: true, theme: 'system', focusMode: true });
check('settings: simpan focusMode true', saved.focusMode === true);
check('settings: muat kembali focusMode true', (await loadSettings(dir)).focusMode === true);

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
check('UI: tombol header Mode Fokus (kamus i18n)', appTsx.includes("tr('header.focusEnter')") && appTsx.includes("tr('header.focusExit')") && appTsx.includes('toggleFocusMode') && stringsTs.includes("'header.focusEnter': 'Mode Fokus'"));
check('UI: bar mode fokus saat aktif (kamus i18n)', appTsx.includes("tr('focus.title')") && stringsTs.includes("'focus.title': 'Mode Fokus aktif'"));
check('UI: Esc keluar dari mode fokus', appTsx.includes("e.key === 'Escape' && settings.focusMode"));
const hidden = [
  ['history.title', 'Riwayat Scan'],
  ['stats.title', 'Statistik Temuan'],
  ['weekly.title', 'Ringkasan Mingguan'],
  ['schedules.title', 'Jadwal Scan Berkala'],
  ['settings.title', 'Pengaturan — API Key'],
];
const wrapped = hidden.every(([key, idText]) => {
  const idx = appTsx.indexOf(`<h2>{tr('${key}')}</h2>`);
  if (idx === -1) return false;
  return appTsx.slice(Math.max(0, idx - 300), idx).includes('!settings.focusMode && (') && stringsTs.includes(`'${key}': '${idText}'`);
});
check('UI: 5 panel sekunder dibungkus kondisional focusMode', wrapped, hidden.map(([, t]) => t).join(' | '));
const outsideConditional = (key) => {
  const idx = appTsx.indexOf(`<h2>{tr('${key}')}</h2>`);
  return idx !== -1 && !appTsx.slice(Math.max(0, idx - 300), idx).includes('!settings.focusMode && (');
};
check('UI: Dasbor Perintah + Kotak Masuk tetap di luar kondisional', outsideConditional('dashboard.title') && outsideConditional('team.title'));
const shortcutsTs = readFileSync(new URL('../src/ui/shortcuts.ts', import.meta.url), 'utf-8');
check('pintasan: toggle-focus Ctrl/⌘+Shift+F terdaftar', shortcutsTs.includes('toggle-focus') && shortcutsTs.includes("key: 'f'"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 16 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 16 LULUS.');
