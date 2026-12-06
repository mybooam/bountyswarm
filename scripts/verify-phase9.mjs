/**
 * Verifikasi Fase 9 — notifikasi + ekspor laporan.
 *
 * - Converter Markdown→HTML (modul murni, dikompilasi ke dist-electron):
 *   heading/list/escape + nama file aman + halaman PDF lengkap.
 * - Settings store: roundtrip + default di temp dir.
 * - PDF render (printToPDF) adalah API bawaan Electron dan hanya bisa
 *   jalan di proses Electron — di sini diverifikasi keberadaan fungsi
 *   renderReportPdf di modul terkompilasi + HTML yang ia render;
 *   render sungguhan terjadi saat Bos menekan "Ekspor PDF" di aplikasi.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownToHtml, reportPageHtml, sanitizeExportFilename } from '../dist-electron/src/reports/markdownToHtml.js';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../dist-electron/electron/settingsStore.js';
import { renderReportPdf, writeMarkdownFile, exportMarkdownText } from '../dist-electron/electron/reportExport.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1) Converter.
const html = markdownToHtml('# XSS di /cari\n\n- Port 22 terbuka\n- **Kritis**: `curl` bukti\n\n```\n<script>x</script>\n```');
check('converter: heading + list + bold + code inline', html.includes('<h1>XSS di /cari</h1>') && html.includes('<li>Port 22 terbuka</li>') && html.includes('<strong>Kritis</strong>') && html.includes('<code>curl</code>'));
check('converter: blok kode di-escape', html.includes('&lt;script&gt;x&lt;/script&gt;') && !html.includes('<script>x</script>'));
check('nama file: judul → slug aman', sanitizeExportFilename('XSS di Pencarian! (2026)') === 'xss-di-pencarian-2026');
check('halaman PDF: judul + CSS + isi', reportPageHtml('T', '# A').includes('<style>') && reportPageHtml('T', '# A').includes('<h1>A</h1>'));
check('export markdown: tambah newline akhir', exportMarkdownText('# A') === '# A\n' && exportMarkdownText('# A\n') === '# A\n');
check('renderReportPdf tersedia (Electron-only)', typeof renderReportPdf === 'function');

// 2) Settings store.
const dir = mkdtempSync(join(tmpdir(), 'bountyswarm-v9-settings-'));
try {
  check('settings: default notifikasi aktif', (await loadSettings(dir)).notificationsEnabled === true && DEFAULT_SETTINGS.notificationsEnabled === true);
  await saveSettings(dir, { notificationsEnabled: false });
  check('settings: roundtrip off', (await loadSettings(dir)).notificationsEnabled === false);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 3) Tulis file markdown laporan (helper yang dipakai handler ekspor).
const dir2 = mkdtempSync(join(tmpdir(), 'bountyswarm-v9-export-'));
try {
  const { readFileSync } = await import('node:fs');
  const target = join(dir2, 'laporan.md');
  await writeMarkdownFile(target, '# Laporan\n\nIsi temuan.');
  check('ekspor md: file tertulis + isi sama', readFileSync(target, 'utf-8') === '# Laporan\n\nIsi temuan.\n');
} finally {
  rmSync(dir2, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 9 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 9 LULUS.');
