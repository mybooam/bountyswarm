/**
 * Verifikasi Fase 13 — pintasan keyboard.
 *
 * - Modul murni src/ui/shortcuts.ts (renderer-side) dibundel dengan
 *   esbuild lalu diuji pencocokannya (pola Fase 10/12).
 * - Integrasi di App.tsx diperiksa struktural (listener keydown, ref
 *   kotak perintah, overlay bantuan, guard saat modal persetujuan).
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v13-shortcuts-${process.pid}.mjs`);
await build({
  entryPoints: ['src/ui/shortcuts.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { matchShortcut, formatShortcutLabel, SHORTCUTS } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const ev = (o) => ({ key: 'k', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
check('cocok: Ctrl+K / Cmd+K fokus perintah', matchShortcut(ev({ key: 'k', ctrlKey: true })) === 'focus-command' && matchShortcut(ev({ key: 'k', metaKey: true })) === 'focus-command');
check('cocok: Ctrl+Enter kirim, Ctrl+Shift+S full scan', matchShortcut(ev({ key: 'Enter', ctrlKey: true })) === 'send-command' && matchShortcut(ev({ key: 's', ctrlKey: true, shiftKey: true })) === 'run-full-scan');
check('cocok: Ctrl+E ekspor, ? bantuan', matchShortcut(ev({ key: 'e', ctrlKey: true })) === 'export-markdown' && matchShortcut(ev({ key: '?', shiftKey: true })) === 'toggle-help');
check('tolak: k polos, Ctrl+S tanpa shift, ? tanpa shift', matchShortcut(ev({ key: 'k' })) === null && matchShortcut(ev({ key: 's', ctrlKey: true })) === null && matchShortcut(ev({ key: '?', shiftKey: false })) === null);
check('label: ⌘ di mac, Ctrl di lainnya', formatShortcutLabel(SHORTCUTS[0], true) === '⌘ + K' && formatShortcutLabel(SHORTCUTS[0], false) === 'Ctrl + K');

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('App: listener keydown + ref kotak perintah', appTsx.includes("addEventListener('keydown'") && appTsx.includes('commandInputRef'));
check('App: overlay bantuan dari daftar SHORTCUTS', appTsx.includes('showHelp') && appTsx.includes('SHORTCUTS.map'));
check('App: pintasan dimatikan saat modal persetujuan', appTsx.includes('if (approval) return;'));
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('CSS: gaya .kbd ada', css.includes('.kbd'));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 13 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 13 LULUS.');
