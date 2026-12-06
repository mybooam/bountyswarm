/**
 * Verifikasi Fase 8 — lampiran HackerOne + riwayat scan.
 *
 * - Lampiran: server stub HackerOne (intent → upload multipart → create
 *   report). Menguji aliran lengkap + fallback saat intent gagal.
 * - Riwayat: modul store sungguhan (append/load/delete di temp dir) +
 *   diff temuan antar dua scan.
 */
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  submitToHackerOneWithAttachments,
  validateAttachmentFiles,
} from '../dist-electron/electron/integrations/hackerone.js';
import { appendScan, loadHistory, deleteScan } from '../dist-electron/electron/scanHistory.js';
import { diffFindings } from '../dist-electron/src/history/scanHistory.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const enc = new TextEncoder();
const CREDS = { username: 'stub-user', token: 'stub-token' };
const LONG_MD = 'Langkah reproduksi yang cukup panjang untuk lolos validasi minimal lima puluh karakter.';

/** Stub HackerOne: intentFail=true → intent creation 422 (Report Assistant off). */
function makeH1Stub({ intentFail = false } = {}) {
  let lastReportBody = null;
  let lastUploadContentType = '';
  let lastUploadFileCount = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/v1/hackers/report_intents') {
        if (intentFail) {
          res.writeHead(422);
          res.end(JSON.stringify({ errors: [{ detail: 'Report Assistant is not enabled for this program.' }] }));
          return;
        }
        res.writeHead(201);
        res.end(JSON.stringify({ data: { id: '77', type: 'report-intent' } }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/hackers/report_intents/77/attachments') {
        lastUploadContentType = req.headers['content-type'] ?? '';
        lastUploadFileCount = (raw.toString('utf-8').match(/filename="/g) ?? []).length;
        res.writeHead(201);
        const data = Array.from({ length: Math.max(lastUploadFileCount, 1) }, (_, i) => ({
          id: String(901 + i),
          type: 'attachment',
          attributes: { file_name: `file${i + 1}`, file_size: 4 },
        }));
        res.end(JSON.stringify({ data }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/hackers/reports') {
        lastReportBody = JSON.parse(raw.toString('utf-8'));
        res.writeHead(201);
        res.end(JSON.stringify({ data: { id: '1234567', type: 'report' } }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ errors: [{ detail: 'not found' }] }));
    });
  });
  return {
    server,
    get lastReportBody() {
      return lastReportBody;
    },
    get lastUploadContentType() {
      return lastUploadContentType;
    },
    get lastUploadFileCount() {
      return lastUploadFileCount;
    },
  };
}

async function listen(stub, port) {
  await new Promise((resolve, reject) => {
    stub.server.once('error', reject);
    stub.server.listen(port, '127.0.0.1', resolve);
  });
}

// 1) Aliran lengkap dengan 2 lampiran.
const stub = makeH1Stub();
await listen(stub, 18082);
try {
  const result = await submitToHackerOneWithAttachments(
    CREDS,
    { teamHandle: 'acme', title: 'XSS di pencarian', vulnerabilityInformation: LONG_MD },
    [
      { fileName: 'bukti.png', data: enc.encode('PNG!') },
      { fileName: 'log.txt', data: enc.encode('log') },
    ],
    { baseUrl: 'http://127.0.0.1:18082' },
  );
  check('h1 lampiran: laporan terkirim', result.reportId === '1234567', `ID ${result.reportId}`);
  check('h1 lampiran: 2 attachment id kembali', result.attachmentIds.length === 2, result.attachmentIds.join(','));
  check('h1 lampiran: upload multipart files[]', stub.lastUploadContentType.includes('multipart/form-data') && stub.lastUploadFileCount === 2, stub.lastUploadContentType.split(';')[0]);
  const attrs = stub.lastReportBody?.data?.attributes ?? {};
  check('h1 lampiran: attachment_ids di payload', JSON.stringify(attrs.attachment_ids) === JSON.stringify(['901', '902']));
  check('h1 lampiran: referensi {F<id>} di markdown', String(attrs.vulnerability_information ?? '').includes('{F901}') && String(attrs.vulnerability_information ?? '').includes('{F902}'));
  check('h1 lampiran: severity tetap terkirim', attrs.severity_rating === 'medium');
} finally {
  stub.server.close();
}

// 2) Intent gagal → laporan tetap terkirim tanpa lampiran.
const stub2 = makeH1Stub({ intentFail: true });
await listen(stub2, 18083);
try {
  const result = await submitToHackerOneWithAttachments(
    CREDS,
    { teamHandle: 'acme', title: 'XSS di pencarian', vulnerabilityInformation: LONG_MD },
    [{ fileName: 'bukti.png', data: enc.encode('PNG!') }],
    { baseUrl: 'http://127.0.0.1:18083' },
  );
  check('h1 fallback: laporan tetap terkirim saat intent gagal', result.reportId === '1234567');
  check('h1 fallback: attachmentsSkipped tercatat', result.attachmentsSkipped === true && result.failedAttachments.length === 1);
  check('h1 fallback: payload tanpa attachment_ids', stub2.lastReportBody?.data?.attributes?.attachment_ids === undefined);
} finally {
  stub2.server.close();
}

// 3) Validasi lampiran menolak file raksasa.
try {
  validateAttachmentFiles([{ fileName: 'besar.bin', data: new Uint8Array(11 * 1024 * 1024) }]);
  check('validasi lampiran: file >10MB ditolak', false);
} catch (e) {
  check('validasi lampiran: file >10MB ditolak', /terlalu besar/.test(e.message));
}

// 4) Riwayat scan: store + diff.
const userData = mkdtempSync(join(tmpdir(), 'bountyswarm-v8-history-'));
try {
  const rec = (id, titles) => ({
    id,
    createdAt: Date.now(),
    target: '127.0.0.1',
    program: null,
    source: 'llm',
    steps: [{ stepId: 's1', tool: 'nmap', target: '127.0.0.1', status: 'ok' }],
    findings: titles.map((t) => ({ title: t, severity: 'medium', confidence: 'high' })),
    discarded: [],
    reportMarkdown: '# Laporan',
  });
  await appendScan(userData, rec('scan-1', ['Port 22 terbuka', 'Header keamanan hilang']));
  await appendScan(userData, rec('scan-2', ['Port 22 terbuka', 'XSS di /cari']));
  const loaded = await loadHistory(userData);
  check('riwayat: 2 entri tersimpan, terbaru di depan', loaded.length === 2 && loaded[0].id === 'scan-2');
  const diff = diffFindings(loaded[1].findings, loaded[0].findings);
  check(
    'riwayat: diff antar scan benar',
    diff.added.length === 1 && diff.added[0].title === 'XSS di /cari' && diff.removed.length === 1 && diff.unchanged.length === 1,
    `baru: ${diff.added.length}, hilang: ${diff.removed.length}, tetap: ${diff.unchanged.length}`,
  );
  const kept = await deleteScan(userData, 'scan-1');
  check('riwayat: hapus satu entri', kept.length === 1 && kept[0].id === 'scan-2');
} finally {
  rmSync(userData, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 8 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 8 LULUS.');
