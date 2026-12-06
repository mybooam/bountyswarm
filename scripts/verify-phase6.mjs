/**
 * Verifikasi Fase 6 — template Nuclei bawaan + scope program.
 *
 * - Template: runner Nuclei ASLI (dist-electron) melawan server HTTP lokal.
 *   Server sengaja mengirim header `Server: SimpleHTTP/...` dan TIDAK
 *   mengirim security header — template bawaan `http/technologies` dan
 *   `http/missing-security-headers` HARUS cocok; `http/exposed-git-config`
 *   TIDAK boleh cocok (404 tanpa "[core]").
 * - Scope: logika scope diuji unit (tests/scope.test.ts, dijalankan lewat
 *   `npm test` sebelum skrip ini). Skrip ini memverifikasi nmap masih
 *   jalan lewat runner `spawn` (regresi Fase 5) dan template bawaan
 *   ter-resolve dari <repo>/templates/nuclei tanpa nuclei-templates.
 */
import http from 'node:http';
import net from 'node:net';
import { runNuclei } from '../dist-electron/electron/mcp/nuclei.js';
import { runNmap } from '../dist-electron/electron/mcp/nmap.js';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const HTTP_PORT = 18080;
const NMAP_PORT = 999;

const server = http.createServer((req, res) => {
  res.setHeader('Server', 'SimpleHTTP/0.6 Python/3.12.3');
  if (req.url === '/.git/config') {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Error response\n');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<html><body>BOUNTYSWARM-TEST-MARKER</body></html>\n');
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(HTTP_PORT, '127.0.0.1', resolve);
});

const listener = net.createServer((s) => {
  s.on('error', () => undefined);
  // Tutup koneksi segera: listener yang menahan socket terbuka selamanya
  // membuat nmap -sV menunggu banner tanpa batas (service version
  // detection). Server sungguhan merespons/menutup; test ini menutup.
  s.end();
});
listener.on('error', () => undefined);
await new Promise((resolve) => listener.listen(NMAP_PORT, '127.0.0.1', resolve));

try {
  // 1) Template http/technologies — ter-resolve ke template bawaan
  // (http-technologies) bila resmi belum terpasang, atau ke direktori
  // resmi (tech-detect) bila sudah terpasang (Fase 7: resmi didahulukan).
  const tech = await runNuclei({ targetUrl: `http://127.0.0.1:${HTTP_PORT}/` });
  check(
    'nuclei: http/technologies cocok (bawaan atau resmi)',
    tech.findings.length >= 1 &&
      tech.findings.some((f) => f.templateId === 'http-technologies' || f.templateId === 'tech-detect'),
    JSON.stringify(tech.findings),
  );

  // 2) Template bawaan http/missing-security-headers — server tidak kirim HSTS/CSP/XFO.
  const headers = await runNuclei({ targetUrl: `http://127.0.0.1:${HTTP_PORT}/`, templates: 'http/missing-security-headers' });
  check(
    'nuclei bawaan: http/missing-security-headers cocok',
    headers.findings.length >= 1 && headers.findings.some((f) => f.templateId === 'http-missing-security-headers'),
    JSON.stringify(headers.findings),
  );

  // 3) Template bawaan http/exposed-git-config — 404 tanpa "[core]" → tidak cocok.
  const git = await runNuclei({ targetUrl: `http://127.0.0.1:${HTTP_PORT}/`, templates: 'http/exposed-git-config' });
  check('nuclei bawaan: http/exposed-git-config tidak cocok (aman)', git.findings.length === 0, JSON.stringify(git.findings));

  // 4) Regresi runner spawn: nmap masih jalan.
  const nmap = await runNmap({ target: '127.0.0.1', ports: `${NMAP_PORT}` });
  check(
    'nmap via runner spawn: port 999 open',
    nmap.openPorts.some((p) => p.port === NMAP_PORT),
    JSON.stringify(nmap.openPorts),
  );
} finally {
  server.close();
  listener.close();
}

if (failures > 0) {
  console.error(`\n${failures} pemeriksaan Fase 6 GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 6 LULUS.');
