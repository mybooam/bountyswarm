/**
 * Verifikasi Fase 16 — mode fokus (sembunyikan panel).
 *
 * - settingsStore (main-side, dikompilasi ke dist-electron): default
 *   focusMode false + roundtrip simpan/muat di direktori temp.
 * - Struktural di App.tsx: tombol header + bar mode fokus + Esc keluar +
 *   5 panel sekunder dibungkus kondisional + pintasan di shortcuts.ts.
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
check('UI: tombol header Mode Fokus', appTsx.includes('Mode Fokus') && appTsx.includes('toggleFocusMode'));
check('UI: bar mode fokus saat aktif', appTsx.includes('Mode Fokus aktif'));
check('UI: Esc keluar dari mode fokus', appTsx.includes("e.key === 'Escape' && settings.focusMode"));
const hidden = ['Riwayat Scan', 'Statistik Temuan', 'Ringkasan Mingguan', 'Jadwal Scan Berkala', 'Pengaturan — API Key'];
const wrapped = hidden.every((h) => {
  const idx = appTsx.indexOf(`<h2>${h}</h2>`);
  if (idx === -1) return false;
  return appTsx.lastIndexOf('!settings.focusMode && (', idx) > appTsx.lastIndexOf('</section>', idx - 1) || appTsx.slice(Math.max(0, idx - 120), idx).includes('!settings.focusMode && (');
});
check('UI: 5 panel sekunder dibungkus kondisional focusMode', wrapped, hidden.join(' | '));
check('UI: Dasbor Perintah + Kotak Masuk tetap di luar kondisional', appTsx.includes('<h2>Dasbor Perintah</h2>') && !appTsx.slice(0, appTsx.indexOf('<h2>Dasbor Perintah</h2>')).includes('!settings.focusMode && ('));
const shortcutsTs = readFileSync(new URL('../src/ui/shortcuts.ts', import.meta.url), 'utf-8');
check('pintasan: toggle-focus Ctrl/⌘+Shift+F terdaftar', shortcutsTs.includes('toggle-focus') && shortcutsTs.includes("key: 'f'"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 16 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 16 LULUS.');
