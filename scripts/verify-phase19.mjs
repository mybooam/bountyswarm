/**
 * Verifikasi Fase 19 — tampilan detail temuan (modal).
 *
 * - Helper murni src/history/findingDetail.ts dibundel dengan esbuild
 *   lalu diuji (teks salinan lengkap vs minimal).
 * - Struktural di App.tsx: state modal, tombol "Lihat temuan" di Inbox
 *   + Riwayat, Esc menutup modal, tombol salin, markup modal.detail.
 * - CSS .modal.detail + .detail-evidence.
 */
import { readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundlePath = join(tmpdir(), `bountyswarm-v19-detail-${process.pid}.mjs`);
await build({
  entryPoints: ['src/history/findingDetail.ts'],
  bundle: true,
  format: 'esm',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { formatFindingCopy } = await import(pathToFileURL(bundlePath).href);
rmSync(bundlePath, { force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const finding = {
  title: 'Port 22 terbuka',
  severity: 'medium',
  confidence: 'high',
  evidence: 'nmap: 22/tcp open',
  reproduction: 'nmap -p 22 127.0.0.1',
  recommendation: 'Batasi SSH.',
};
const full = formatFindingCopy(finding, { target: '127.0.0.1', program: 'acme', scannedAt: 1000, source: 'llm', scheduled: true, tools: ['nmap'] });
check('salinan: konteks lengkap + 3 bagian', full.includes('Program: acme') && full.includes('Bukti:\nnmap: 22/tcp open') && full.includes('Rekomendasi:\nBatasi SSH.'));
const minimal = formatFindingCopy(finding, { target: 'example.com', source: 'template-fallback', tools: [] });
check('salinan: konteks minimal tanpa tebakan', !minimal.includes('Program:') && !minimal.includes('Dipindai:') && minimal.includes('Target: example.com'));

const appTsx = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf-8');
check('UI: state modal detailFinding', appTsx.includes('detailFinding') && appTsx.includes('openFindingDetail'));
const stringsTs = readFileSync(new URL('../src/i18n/strings.ts', import.meta.url), 'utf-8');
const lihatCount = (appTsx.match(/tr\('inbox\.viewFinding'\)/g) || []).length;
check('UI: tombol "Lihat temuan" di Inbox + Riwayat (kamus i18n)', stringsTs.includes('Lihat temuan') && lihatCount === 2, `${lihatCount} tombol`);
check('UI: Esc menutup modal detail', appTsx.includes("e.key === 'Escape' && detailFinding"));
check('UI: modal detail + tombol salin', appTsx.includes('className="modal detail"') && appTsx.includes('copyDetailEvidence') && appTsx.includes("tr('modal.detail.copy')"));
check('UI: modal menampilkan bukti/reproduksi/rekomendasi', appTsx.includes("tr('modal.detail.evidence')") && appTsx.includes("tr('modal.detail.reproduction')") && appTsx.includes("tr('modal.detail.recommendation')"));
const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf-8');
check('CSS: .modal.detail + .detail-evidence', css.includes('.modal.detail') && css.includes('.detail-evidence'));

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 19 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 19 LULUS.');
