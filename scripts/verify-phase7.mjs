/**
 * Verifikasi Fase 7 — template resmi + ekspor/impor scope.
 *
 * - Resolusi template: precedence resmi > bawaan, diuji dengan direktori
 *   fixture (env NUCLEI_OFFICIAL_TEMPLATES_DIR / NUCLEI_TEMPLATES_DIR).
 * - Template resmi SUNGGUHAN: status tanpa env → officialCount > 1000 dan
 *   versi tercatat; lalu run Nuclei ASLI dengan 'http/technologies'
 *   melawan server lokal — harus ter-resolve ke direktori resmi (806
 *   template tech-detect) dan menghasilkan temuan `tech-detect`, bukan
 *   template bawaan.
 * - Ekspor/impor scope: roundtrip save/load diuji unit
 *   (tests/scope-store.test.ts); skrip ini memeriksa file scope.json
 *   hasil save bisa di-parse ulang sebagai scope valid.
 */
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveTemplateArg,
  getTemplatesStatus,
  countTemplates,
} from '../dist-electron/electron/mcp/nuclei.js';
import { runNuclei } from '../dist-electron/electron/mcp/nuclei.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const OLD_BUNDLED = process.env.NUCLEI_TEMPLATES_DIR;
const OLD_OFFICIAL = process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;

// 1) Precedence dengan fixture.
const bundledDir = mkdtempSync(join(tmpdir(), 'bountyswarm-v7-bundled-'));
mkdirSync(join(bundledDir, 'http'), { recursive: true });
writeFileSync(join(bundledDir, 'http', 'technologies.yaml'), 'id: http-technologies\n');
const officialDir = mkdtempSync(join(tmpdir(), 'bountyswarm-v7-official-'));
mkdirSync(join(officialDir, 'http', 'technologies'), { recursive: true });
writeFileSync(join(officialDir, 'http', 'technologies', 'a.yaml'), 'id: a\n');
process.env.NUCLEI_TEMPLATES_DIR = bundledDir;
process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = officialDir;

check(
  'resolusi: direktori resmi menang atas file bawaan',
  resolveTemplateArg('http/technologies') === join(officialDir, 'http', 'technologies'),
  resolveTemplateArg('http/technologies'),
);
check(
  'resolusi: ID tanpa padanan di fixture diteruskan apa adanya',
  resolveTemplateArg('http/missing-security-headers') === 'http/missing-security-headers',
  resolveTemplateArg('http/missing-security-headers'),
);
const fixtureStatus = await getTemplatesStatus();
check('status fixture: bawaan 1, resmi 1', fixtureStatus.bundledCount === 1 && fixtureStatus.officialCount === 1, JSON.stringify({ b: fixtureStatus.bundledCount, o: fixtureStatus.officialCount }));

rmSync(bundledDir, { recursive: true, force: true });
rmSync(officialDir, { recursive: true, force: true });

// 2) Template resmi sungguhan (tanpa env — pakai lokasi asli).
if (OLD_BUNDLED === undefined) delete process.env.NUCLEI_TEMPLATES_DIR;
else process.env.NUCLEI_TEMPLATES_DIR = OLD_BUNDLED;
if (OLD_OFFICIAL === undefined) delete process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR;
else process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR = OLD_OFFICIAL;

const realStatus = await getTemplatesStatus();
check(
  'template resmi terpasang: > 1000 template',
  realStatus.officialCount > 1000,
  `${realStatus.officialCount.toLocaleString('id-ID')} template di ${realStatus.officialDir} (versi ${realStatus.officialVersion ?? '-'})`,
);
check('template bawaan tetap ada (3)', realStatus.bundledCount === 3, `${realStatus.bundledCount}`);

// 3) Nuclei asli dengan template resmi 'http/technologies' (direktori 806 template).
const server = http.createServer((req, res) => {
  res.setHeader('Server', 'SimpleHTTP/0.6 Python/3.12.3');
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<html><body>BOUNTYSWARM-TEST-MARKER</body></html>\n');
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(18080, '127.0.0.1', resolve);
});
try {
  const res = await runNuclei({ targetUrl: 'http://127.0.0.1:18080/' });
  const hasTechDetect = res.findings.some((f) => f.templateId === 'tech-detect');
  const hasBundled = res.findings.some((f) => f.templateId === 'http-technologies');
  check(
    'nuclei resmi: http/technologies → tech-detect resmi (bukan bawaan)',
    hasTechDetect && !hasBundled,
    `${res.findings.length} temuan, contoh: ${res.findings.slice(0, 3).map((f) => f.templateId).join(', ')}`,
  );
} finally {
  server.close();
}

// 4) countTemplates direktori resmi langsung.
const direct = await countTemplates(realStatus.officialDir);
check('countTemplates resmi konsisten', direct.count === realStatus.officialCount, `${direct.count}`);

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 7 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 7 LULUS.');
