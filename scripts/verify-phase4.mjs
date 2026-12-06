/**
 * Verifikasi integrasi Fase 4: pipeline penuh Planner -> Executor -> Analyst -> Reporter.
 * - LLM: stub Ollama di 127.0.0.1:11435 (via OLLAMA_BASE_URL) — provider
 *   cloud dilewati karena tidak ada key (membuktikan jalur fallback router).
 * - Tool: MCP server + nmap SUNGGUHAN, port terbuka SUNGGUHAN (listener :18099).
 *
 * Prasyarat: nmap terpasang. Jalankan SETELAH `npm run build`:
 *   node scripts/verify-phase4.mjs
 */
import { createRequire } from 'node:module';
import net from 'node:net';
import { startStubOllama } from './stub-ollama.mjs';

process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11435';
process.env.OLLAMA_MODEL = 'llama3.1:8b';

const require = createRequire(import.meta.url);
const { runPlannerTask, runExecutorStep, runAnalystTask, runReporterTask } = require('../dist-electron/src/agents/crew.js');
const { generateText } = require('../dist-electron/src/llm/generate.js');
const { priorityFor } = require('../dist-electron/src/llm/agentModels.js');
const { createMcpServer } = require('../dist-electron/electron/mcp/server.js');
const { ApprovalStore } = require('../dist-electron/electron/mcp/approvals.js');
const { callMcpTool } = require('../dist-electron/electron/mcp/client.js');

const BEARER = 'verify-phase4-bearer';
const PORT = 999; // di dalam rentang default nmap 1-1024 (skrip jalan sebagai root, jadi boleh bind <1024)
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures.push(name);
};

/** llmGenerate untuk satu agen: prioritas provider agen itu, tanpa key (fallback ke Ollama stub). */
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

const listener = net.createServer((socket) => {
  socket.on('error', () => undefined);
  socket.end();
});
await new Promise((resolve) => listener.listen(PORT, '127.0.0.1', resolve));

const stub = await startStubOllama(11435);
const store = new ApprovalStore();
const mcp = createMcpServer({ bearerToken: BEARER, approvalStore: store });
const { url: mcpUrl } = await mcp.start();

try {
  // 1. Planner (Gemini tanpa key -> fallback Ollama stub)
  const planRes = await runPlannerTask('Pindai localhost untuk port terbuka', llmFor('planner'));
  check('Planner source = llm', planRes.source === 'llm', `source=${planRes.source}`);
  const nmapStep = planRes.plan.steps.find((s) => s.tool === 'nmap');
  check('Rencana berisi langkah nmap', !!nmapStep);

  // 2. Executor (persetujuan otomatis di skrip ini) — nmap sungguhan
  const execRes = await runExecutorStep(nmapStep, {
    requestApproval: async (step, args) => ({
      approved: true,
      approvalToken: store.issue('run_nmap', step.target, { ...args }),
    }),
    callTool: async (tool, args, approvalToken) => {
      const out = await callMcpTool(mcpUrl, BEARER, tool, { ...args, approvalToken });
      return out.error ? { ok: false, error: out.error } : { ok: true, openPorts: out.openPorts ?? [], rawOutput: out.rawOutput ?? '' };
    },
  });
  check('Executor status = done', execRes.status === 'done', `status=${execRes.status} ${execRes.error ?? ''}`);
  check(
    `Port ${PORT} terdeteksi open oleh nmap sungguhan`,
    (execRes.openPorts ?? []).some((p) => p.port === PORT && p.state === 'open'),
    JSON.stringify(execRes.openPorts),
  );

  // 3. Analyst (DeepSeek tanpa key -> fallback Ollama stub)
  const toolInputs = [{
    stepId: nmapStep.id, tool: 'run_nmap', target: 'localhost', status: execRes.status,
    openPorts: execRes.openPorts ?? [], rawOutput: execRes.rawOutput,
  }];
  const analysis = await runAnalystTask(toolInputs, llmFor('analyst'));
  check('Analyst source = llm', analysis.source === 'llm', `source=${analysis.source}`);
  check('Analyst menemukan port terbuka sebagai temuan', analysis.findings.length >= 1, `${analysis.findings.length} temuan`);

  // 4. Reporter (Claude/Gemini tanpa key -> fallback Ollama stub)
  const report = await runReporterTask(analysis.findings, 'localhost', llmFor('reporter'));
  check('Reporter source = llm', report.source === 'llm', `source=${report.source}`);
  check('Draf laporan berisi judul + severity', report.markdown.includes('#') && /severity/i.test(report.markdown));

  // 5. Jalur fallback: LLM mati -> analisis + laporan lokal tetap jadi
  const fbAnalysis = await runAnalystTask(toolInputs, async () => { throw new Error('LLM mati'); });
  check('Analyst fallback lokal saat LLM mati', fbAnalysis.source === 'template-fallback' && fbAnalysis.findings.length >= 1);
  const fbReport = await runReporterTask(fbAnalysis.findings, 'localhost', async () => { throw new Error('LLM mati'); });
  check('Reporter fallback lokal saat LLM mati', fbReport.source === 'template-fallback' && fbReport.markdown.includes('## Steps to Reproduce'));

  console.log('\nDraf laporan (stub LLM):\n' + report.markdown.split('\n').slice(0, 12).join('\n'));
} finally {
  await mcp.stop();
  stub.close();
  listener.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} pemeriksaan GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 4 LULUS.');
