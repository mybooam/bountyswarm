/**
 * Stub Ollama — HANYA untuk verifikasi Fase 2 di mesin tanpa Ollama.
 * Meniru API Ollama di 127.0.0.1:11434:
 *   GET  /api/tags     -> daftar model
 *   POST /api/generate -> rencana JSON (dibangun dari perintah di prompt)
 *
 * Jalankan:  node scripts/stub-ollama.mjs   (Ctrl+C untuk berhenti)
 * Atau dipakai oleh scripts/verify-phase2.mjs.
 */
import http from 'node:http';

export function buildStubPlan(prompt) {
  const cmdMatch = prompt.match(/Boss command:\n([^\n]+)/);
  const command = cmdMatch ? cmdMatch[1] : 'Pindai localhost';
  const hostMatch = command.match(/([a-z0-9-]+\.[a-z]{2,})/i);
  const target = /localhost/i.test(command) ? 'localhost' : (hostMatch?.[1]?.toLowerCase() ?? 'localhost');
  const lower = command.toLowerCase();
  const steps = [{ title: `Port scan ${target}`, tool: 'nmap', target }];
  if (lower.includes('xss') || lower.includes('sqli') || lower.includes('sql') || lower.includes('nuclei') || lower.includes('vuln')) {
    steps.push({ title: `Template scan ${target} (Nuclei)`, tool: 'nuclei', target });
  }
  if (lower.includes('sqli') || lower.includes('sql')) {
    steps.push({ title: `Uji injeksi SQL pada ${target}`, tool: 'sqlmap', target });
  }
  steps.push({ title: 'Verifikasi temuan (Analyst) + draf laporan (Reporter)', tool: 'manual', target });
  return JSON.stringify({ target, steps });
}

const STUB_SEVERITY = { 5432: 'high', 3306: 'high', 6379: 'high', 27017: 'high', 23: 'high', 22: 'medium', 21: 'medium' };

/** Dispatch berdasarkan peran di prompt: Planner -> rencana, Analyst -> JSON temuan, Reporter -> Markdown. */
export function buildStubResponse(prompt) {
  if (/You are Reporter/i.test(prompt)) {
    const target = prompt.match(/Target: ([^\n]+)/)?.[1]?.trim() ?? 'localhost';
    return [
      `# Laporan Bug Bounty — ${target} (stub)`,
      '',
      '## Summary',
      '',
      `Pemindaian ${target} menemukan port terbuka yang perlu ditindaklanjuti. Laporan ini dibuat oleh stub Ollama untuk verifikasi Fase 4.`,
      '',
      '## Severity',
      '',
      'Overall: **medium**',
      '',
      '## Steps to Reproduce',
      '',
      '1. Jalankan nmap terhadap target dan catat port yang terbuka.',
      '',
      '## Impact',
      '',
      'Layanan yang terekspos dapat dijangkau siapa pun di jaringan.',
      '',
      '## Remediation',
      '',
      'Batasi akses ke port yang tidak perlu diekspos.',
    ].join('\n');
  }
  if (/You are Analyst/i.test(prompt)) {
    const findings = [];
    const seen = new Set();
    for (const m of prompt.matchAll(/(\d+)\/(tcp|udp)\s+open\s+(\S+)/g)) {
      const port = Number(m[1]);
      if (seen.has(port)) continue;
      seen.add(port);
      findings.push({
        title: `Port ${port} (${m[3]}) terbuka`,
        severity: STUB_SEVERITY[port] ?? 'info',
        confidence: 'medium',
        evidence: `nmap: ${port}/${m[2]} open ${m[3]}`,
        reproduction: `nmap -Pn -sT -p ${port} localhost`,
        recommendation: 'Batasi akses ke port ini bila tidak perlu diekspos.',
      });
    }
    return JSON.stringify({ findings, discarded: [] });
  }
  return buildStubPlan(prompt);
}

export function startStubOllama(port = 11434) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'llama3.1:8b', modified_at: new Date().toISOString() }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/generate') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { prompt = '', model = 'llama3.1:8b' } = JSON.parse(body || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model,
          created_at: new Date().toISOString(),
          response: buildStubResponse(prompt),
          done: true,
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await startStubOllama(11434);
  console.log(`Stub Ollama berjalan di http://127.0.0.1:11434 (PID ${process.pid}) — Ctrl+C untuk berhenti.`);
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}
