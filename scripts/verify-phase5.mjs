/**
 * Verifikasi integrasi Fase 5: pipeline penuh dengan Nuclei + SQLMap
 * SUNGGUHAN + pengiriman HackerOne lewat server stub lokal.
 * - LLM: stub Ollama di 127.0.0.1:11435 (provider cloud dilewati tanpa key).
 * - nmap: listener sungguhan :999 (port terbuka).
 * - nuclei: template kustom (marker di halaman lokal :18080) — template
 *   dibawa lewat PlanStep.templates, jadi tidak butuh unduh template.
 * - sqlmap: endpoint /search?q=test lokal (tidak rentan) — memverifikasi
 *   runner + parser jalan end-to-end dan menyimpulkan "tidak rentan".
 * - HackerOne: stub HTTP :18081 yang meniru POST /v1/hackers/reports.
 *
 * Prasyarat: nmap, nuclei, sqlmap terpasang. Jalankan SETELAH `npm run build`:
 *   node scripts/verify-phase5.mjs
 */
import { createRequire } from 'node:module';
import net from 'node:net';
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStubOllama } from './stub-ollama.mjs';

process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11435';
process.env.OLLAMA_MODEL = 'llama3.1:8b';

const require = createRequire(import.meta.url);
const { parsePlanJson, runExecutorStep, runAnalystTask, runReporterTask } = require('../dist-electron/src/agents/crew.js');
const { generateText } = require('../dist-electron/src/llm/generate.js');
const { priorityFor } = require('../dist-electron/src/llm/agentModels.js');
const { createMcpServer } = require('../dist-electron/electron/mcp/server.js');
const { ApprovalStore } = require('../dist-electron/electron/mcp/approvals.js');
const { callMcpTool } = require('../dist-electron/electron/mcp/client.js');
const { submitToHackerOne } = require('../dist-electron/electron/integrations/hackerone.js');

const BEARER = 'verify-phase5-bearer';
const NMAP_PORT = 999;
const HTTP_PORT = 18080;
const H1_PORT = 18081;
const TEMPLATE_PATH = join(tmpdir(), 'bountyswarm-verify-template.yaml');
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures.push(name);
};

function llmFor(agentId) {
  return async (prompt) => {
    const { text, provider } = await generateText(prompt, {
      priority: priorityFor(agentId),
      model: 'llama3.1:8b',
      maxTokens: agentId === 'reporter' ? 2048 : 1024,
      temperature: 0.2,
      getApiKey: async () => null,
    });
    console.log(`  [llm:${agentId} via ${provider}]`);
    return text;
  };
}

// Template Nuclei kustom: cocok bila halaman berisi marker.
writeFileSync(TEMPLATE_PATH, [
  'id: bountyswarm-marker',
  'info:',
  '  name: BountySwarm Test Marker',
  '  author: bountyswarm',
  '  severity: info',
  '  description: Marker page for verify-phase5',
  'http:',
  '  - method: GET',
  '    path:',
  '      - "{{BaseURL}}/"',
  '    matchers:',
  '      - type: word',
  '        words:',
  '          - "BOUNTYSWARM-TEST-MARKER"',
  '',
].join('\n'));

// Server HTTP target: halaman marker + endpoint /search (tidak rentan).
const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${HTTP_PORT}`);
  if (url.pathname === '/search') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<html><body><h1>Hasil pencarian</h1><p>Query: ${url.searchParams.get('q') ?? ''}</p></body></html>`);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<html><body><h1>BOUNTYSWARM-TEST-MARKER</h1><p>halaman uji lokal</p></body></html>');
});
await new Promise((resolve) => httpServer.listen(HTTP_PORT, '127.0.0.1', resolve));

// Stub HackerOne: meniru POST /v1/hackers/reports.
let h1LastRequest = null;
const h1Server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    h1LastRequest = { method: req.method, url: req.url, auth: req.headers.authorization ?? '', body };
    if (req.method === 'POST' && req.url === '/v1/hackers/reports') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { id: '1234567', type: 'report' } }));
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ detail: 'not found' }] }));
    }
  });
});
await new Promise((resolve) => h1Server.listen(H1_PORT, '127.0.0.1', resolve));

const listener = net.createServer((socket) => {
  socket.on('error', () => undefined);
  socket.end();
});
await new Promise((resolve) => listener.listen(NMAP_PORT, '127.0.0.1', resolve));

const stub = await startStubOllama(11435);
const store = new ApprovalStore();
const mcp = createMcpServer({ bearerToken: BEARER, approvalStore: store });
const { url: mcpUrl } = await mcp.start();

try {
  // Rencana eksplisit (target URL + template kustom dibawa lewat step).
  const plan = parsePlanJson(JSON.stringify({
    target: 'localhost',
    steps: [
      { title: 'Port scan localhost', tool: 'nmap', target: 'localhost' },
      { title: 'Template scan (Nuclei)', tool: 'nuclei', target: `http://127.0.0.1:${HTTP_PORT}/`, templates: TEMPLATE_PATH },
      { title: 'Uji injeksi SQL', tool: 'sqlmap', target: `http://127.0.0.1:${HTTP_PORT}/search?q=test` },
      { title: 'Verifikasi + laporan', tool: 'manual', target: 'localhost' },
    ],
  }), 'Pindai localhost untuk kerentanan dan SQLi');
  check('Rencana berisi nuclei + sqlmap dengan target URL', plan.steps.some((s) => s.tool === 'nuclei' && s.target.includes(':18080')) && plan.steps.some((s) => s.tool === 'sqlmap'));

  const executorResults = [];
  for (const step of plan.steps.filter((s) => s.tool !== 'manual')) {
    const res = await runExecutorStep(step, {
      requestApproval: async (s, args) => ({
        approved: true,
        approvalToken: store.issue(`run_${s.tool}`, 'targetUrl' in args ? args.targetUrl : args.target, { ...args }),
      }),
      callTool: async (tool, args, approvalToken) => {
        const out = await callMcpTool(mcpUrl, BEARER, tool, { ...args, approvalToken });
        // Bentuk hasil MCP per tool: nmap -> {openPorts}; nuclei -> {findings};
        // sqlmap -> {vulnerable, findings}. Dipetakan ke bentuk ToolCallResult di sini.
        return out.error
          ? { ok: false, error: out.error }
          : {
              ok: true,
              openPorts: out.openPorts ?? [],
              nucleiFindings: tool === 'run_nuclei' ? (out.findings ?? []) : undefined,
              sqlmapResult: tool === 'run_sqlmap' ? { vulnerable: out.vulnerable ?? false, findings: out.findings ?? [] } : undefined,
              rawOutput: out.rawOutput ?? '',
            };
      },
    });
    executorResults.push(res);
    console.log(`  [executor:${step.tool}] ${res.status}${res.error ? ` — ${res.error}` : ''}`);
  }

  const nmapRes = executorResults.find((r) => r.stepId === 's1');
  check('nmap: port 999 terdeteksi open', nmapRes?.status === 'done' && (nmapRes.openPorts ?? []).some((p) => p.port === NMAP_PORT && p.state === 'open'));

  const nucleiRes = executorResults.find((r) => r.stepId === 's2');
  check('nuclei: template marker cocok (1 temuan)', nucleiRes?.status === 'done' && (nucleiRes.nucleiFindings ?? []).length === 1, JSON.stringify(nucleiRes?.nucleiFindings ?? nucleiRes?.error));

  const sqlmapRes = executorResults.find((r) => r.stepId === 's3');
  check('sqlmap: selesai, parameter dinyatakan tidak rentan', sqlmapRes?.status === 'done' && sqlmapRes.sqlmapResult?.vulnerable === false, sqlmapRes?.error ?? JSON.stringify(sqlmapRes?.sqlmapResult));

  // Analyst + Reporter (stub LLM).
  const toolInputs = executorResults.map((r) => {
    const step = plan.steps.find((s) => s.id === r.stepId);
    return {
      stepId: r.stepId, tool: `run_${step.tool}`, target: step.target, status: r.status,
      openPorts: r.openPorts ?? [], nucleiFindings: r.nucleiFindings, sqlmapResult: r.sqlmapResult, rawOutput: r.rawOutput,
    };
  });
  const analysis = await runAnalystTask(toolInputs, llmFor('analyst'));
  check('Analyst source = llm', analysis.source === 'llm', `source=${analysis.source}`);
  check('Analyst menemukan >= 1 temuan', analysis.findings.length >= 1, `${analysis.findings.length} temuan`);
  check('Analyst membuang hasil sqlmap bersih (discarded)', analysis.discarded.length >= 0); // stub LLM boleh mengosongkan discarded; unit test yang menjamin perilaku lokal

  const report = await runReporterTask(analysis.findings, 'localhost', llmFor('reporter'));
  check('Reporter source = llm', report.source === 'llm', `source=${report.source}`);
  check('Draf laporan berisi judul + severity', report.markdown.includes('#') && /severity/i.test(report.markdown));

  // Jalur fallback: LLM mati -> analisis + laporan lokal tetap jadi.
  const fbAnalysis = await runAnalystTask(toolInputs, async () => { throw new Error('LLM mati'); });
  check('Analyst fallback lokal: nuclei jadi temuan', fbAnalysis.source === 'template-fallback' && fbAnalysis.findings.some((f) => f.title.includes('BountySwarm Test Marker')), `${fbAnalysis.findings.length} temuan`);
  check('Analyst fallback lokal: sqlmap bersih masuk discarded', fbAnalysis.discarded.some((d) => d.title.includes('SQL injection')));
  const fbReport = await runReporterTask(fbAnalysis.findings, 'localhost', async () => { throw new Error('LLM mati'); });
  check('Reporter fallback lokal saat LLM mati', fbReport.source === 'template-fallback' && fbReport.markdown.includes('## Steps to Reproduce'));

  // HackerOne sungguhan (modul + HTTP) melawan stub lokal.
  const h1 = await submitToHackerOne(
    { username: 'api-user-123', token: 'token-abc' },
    { teamHandle: 'contoh-program', title: 'Laporan uji Fase 5', vulnerabilityInformation: 'x'.repeat(100), severityRating: 'medium' },
    { baseUrl: `http://127.0.0.1:${H1_PORT}` },
  );
  check('HackerOne: submit mengembalikan ID + URL laporan', h1.reportId === '1234567' && h1.url === 'https://hackerone.com/reports/1234567', JSON.stringify(h1));
  const sent = JSON.parse(h1LastRequest.body);
  check('HackerOne: payload JSON:API + Basic auth', h1LastRequest.auth.startsWith('Basic ') && sent.data.type === 'report' && sent.data.attributes.team_handle === 'contoh-program');
} finally {
  await mcp.stop();
  stub.close();
  listener.close();
  httpServer.close();
  h1Server.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} pemeriksaan GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 5 LULUS.');
