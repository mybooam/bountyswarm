/**
 * Verifikasi integrasi Fase 2 (provider -> router -> crew) melawan stub Ollama.
 * Membuktikan alur perintah -> rencana dengan source 'llm' tanpa model sungguhan.
 *
 * Jalankan SETELAH `npm run build`:  node scripts/verify-phase2.mjs
 */
import { createRequire } from 'node:module';
import { startStubOllama } from './stub-ollama.mjs';

const require = createRequire(import.meta.url);
const { runPlannerTask } = require('../dist-electron/src/agents/crew.js');
const { generateText } = require('../dist-electron/src/llm/generate.js');
const { checkOllamaStatus } = require('../dist-electron/src/llm/providers/ollama.js');

const server = await startStubOllama(11434);
const failures = [];
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures.push(name);
};

try {
  const status = await checkOllamaStatus();
  check('Ollama status: available', status.available === true);
  check('Ollama status: model terpasang', status.models.includes('llama3.1:8b'), status.models.join(', '));

  const command = 'Pindai example.com untuk XSS dan SQLi, verifikasi, lalu buat draf laporan HackerOne.';
  const result = await runPlannerTask(command, async (prompt) => {
    const { text } = await generateText(prompt, { priority: ['ollama'], model: 'llama3.1:8b', maxTokens: 1024, temperature: 0.2 });
    return text;
  });
  check('Planner source = llm (bukan fallback)', result.source === 'llm', `source=${result.source}`);
  check('Target dikenali', result.plan.target === 'example.com', `target=${result.plan.target}`);
  const tools = result.plan.steps.map((s) => s.tool);
  check('Langkah nmap ada', tools.includes('nmap'));
  check('Langkah nuclei ada', tools.includes('nuclei'));
  check('Langkah sqlmap ada', tools.includes('sqlmap'));
  check('Semua langkah tool butuh persetujuan', result.plan.steps.filter((s) => s.tool !== 'manual').every((s) => s.requiresApproval));
  console.log('\nRencana yang dihasilkan:\n' + JSON.stringify(result.plan, null, 2));
} finally {
  server.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} pemeriksaan GAGAL.`);
  process.exit(1);
}
console.log('\nSemua pemeriksaan Fase 2 LULUS.');
