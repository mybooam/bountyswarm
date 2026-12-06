/**
 * Verifikasi integrasi Fase 3 dengan nmap SUNGGUHAN + MCP server SUNGGUHAN.
 * - Membuka listener TCP di 127.0.0.1:18099 (port yang pasti terbuka),
 * - memanggil run_nmap lewat MCP (Bearer + approvalToken sekali pakai),
 * - memastikan port itu terdeteksi sebagai open, dan jalur tanpa auth
 *   serta tanpa approval DITOLAK sebelum tool berjalan.
 *
 * Prasyarat: nmap terpasang (`sudo apt install nmap`).
 * Jalankan SETELAH `npm run build`:  node scripts/verify-phase3.mjs
 */
import { createRequire } from 'node:module';
import net from 'node:net';

const require = createRequire(import.meta.url);
const { createMcpServer } = require('../dist-electron/electron/mcp/server.js');
const { ApprovalStore } = require('../dist-electron/electron/mcp/approvals.js');

const BEARER = 'verify-phase3-bearer';
const PORT = 18099;
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures.push(name);
};

const listener = net.createServer((socket) => {
  // nmap menutup koneksi secara abrupt (RST) — itu normal untuk connect scan.
  socket.on('error', () => undefined);
  socket.end();
});
await new Promise((resolve) => listener.listen(PORT, '127.0.0.1', resolve));

const store = new ApprovalStore();
const mcp = createMcpServer({ bearerToken: BEARER, approvalStore: store });
const { url } = await mcp.start();

async function rpc(body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}

try {
  const noAuth = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  check('Tanpa Bearer token -> 401', noAuth.status === 401, `status=${noAuth.status}`);

  const args = { target: 'localhost', ports: String(PORT), serviceScan: false };
  const noApproval = await rpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_nmap', arguments: args } },
    BEARER,
  );
  check('Tanpa approvalToken -> ditolak (-32602)', noApproval.json.error?.code === -32602);

  const token = store.issue('run_nmap', 'localhost', args);
  const call = await rpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'run_nmap', arguments: { ...args, approvalToken: token } } },
    BEARER,
  );
  const text = call.json.result?.content?.[0]?.text;
  const result = text ? JSON.parse(text) : {};
  check('MCP tools/call -> 200 + hasil', !call.json.error && typeof text === 'string', call.json.error?.message ?? '');
  check(
    `Port ${PORT}/tcp terdeteksi open oleh nmap sungguhan`,
    Array.isArray(result.openPorts) && result.openPorts.some((p) => p.port === PORT && p.state === 'open'),
    JSON.stringify(result.openPorts ?? result),
  );

  const reuse = await rpc(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run_nmap', arguments: { ...args, approvalToken: token } } },
    BEARER,
  );
  check('Token persetujuan bekas -> ditolak', reuse.json.error?.code === -32602);
} finally {
  await mcp.stop();
  listener.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} pemeriksaan GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 3 LULUS.');
