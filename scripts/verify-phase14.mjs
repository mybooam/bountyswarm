/**
 * Verifikasi Fase 14 — ekspor riwayat scan ke CSV.
 *
 * - Modul murni src/history/csvExport.ts dikompilasi ke dist-electron
 *   (diimpor main.ts) — diuji langsung dari sana dengan riwayat fixture.
 * - IPC bounty:export-history-csv diperiksa struktural di main.ts
 *   (dialog simpan + tulis file + audit); klik sungguhan di aplikasi.
 */
import { readFileSync } from 'node:fs';
import { CSV_HEADERS, csvFilename, historyToCsv } from '../dist-electron/src/history/csvExport.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const rec = (over) => ({
  id: 'r1',
  createdAt: new Date('2026-12-05T10:00:00Z').getTime(),
  target: '127.0.0.1',
  program: null,
  source: 'llm',
  steps: [{ stepId: 's1', tool: 'nmap', target: '127.0.0.1', status: 'ok' }],
  findings: [],
  discarded: [],
  reportMarkdown: '# Laporan',
  ...over,
});

const csv = historyToCsv([
  rec({
    id: 'r1',
    program: 'acme',
    scheduleId: 'sched-1',
    findings: [{ title: 'Port 22 terbuka', severity: 'medium', confidence: 'high' }],
    discarded: [{ title: 'Dugaan, "XSS"', reason: 'tidak terverifikasi' }],
  }),
  rec({ id: 'r2', target: 'example.com', steps: [] }),
]);
const lines = csv.trim().split('\n');
check('CSV: header 14 kolom', lines[0] === CSV_HEADERS.join(',') && CSV_HEADERS.length === 14);
check('CSV: 3 baris data (1 finding + 1 discarded + 1 scan kosong)', lines.length === 4, `${lines.length} baris total`);
check('CSV: baris finding lengkap', lines[1].includes('finding,Port 22 terbuka,medium,high,') && lines[1].includes(',acme,ya,'));
check('CSV: discarded dikutip (koma+kutip)', lines[2].includes('"Dugaan, ""XSS"""') && lines[2].includes('tidak terverifikasi'));
check('CSV: scan tanpa langkah/temuan tetap satu baris', lines[3].startsWith('r2,2026-12-05T10:00:00.000Z,example.com,,tidak,llm,,,,,,'));
check('nama file: format tanggal', csvFilename(new Date(2026, 11, 6)) === 'bountyswarm-riwayat-2026-12-06.csv');

const mainTs = readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf-8');
check('IPC: bounty:export-history-csv ada + dialog simpan + audit', mainTs.includes("bounty:export-history-csv") && mainTs.includes("history.exported"));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 14 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 14 LULUS.');
