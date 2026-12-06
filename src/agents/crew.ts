/**
 * Crew — orkestrasi agen SECARA NATIVE di TypeScript.
 *
 * Keputusan arsitektur (Fase 2): CrewAI adalah library Python — membawanya
 * ke Electron berarti membundel runtime Python + dependensinya ke dalam
 * aplikasi desktop, untuk satu agen yang alurnya masih sekuensial. Itu
 * biaya besar untuk manfaat kecil. Sebagai gantinya, crew ini menerapkan
 * semantik yang sama dengan cara yang bisa diuji tanpa dependensi berat:
 *  - setiap agen punya role / goal / backstory (lihat src/agents/team.ts),
 *  - proses SEQUENTIAL: Planner → (Fase 4: Executor → Analyst → Reporter),
 *  - setiap "task" adalah: bangun prompt dari definisi agen → panggil LLM
 *    → parse + validasi output → serahkan ke agen berikutnya.
 * Jika di Fase 4 handoff antar-agen menjadi kompleks (cabang, retry,
 * state bersama), saat itulah LangGraph.js (@langchain/langgraph) layak
 * dipertimbangkan — bukan sekarang.
 */
import type { Plan, PlanStep } from '../../electron/preload';
import { TEAM, planFromCommand, type AgentDef } from './team';
import { isAllowedTarget } from '../security/validate';
import { CodedError, errorMessage, type ErrorCode, type ErrorParams } from '../i18n/errors';
import type { Language } from '../i18n/strings';
import { defaultNmapArgs, type NmapArgs, type OpenPort } from '../tools/nmap';
import { defaultNucleiArgs, type NucleiArgs, type NucleiFinding } from '../tools/nuclei';
import { defaultSqlmapArgs, type SqlmapArgs, type SqlmapFinding } from '../tools/sqlmap';

export type PlanSource = 'llm' | 'template-fallback';

export interface PlannerResult {
  plan: Plan;
  source: PlanSource;
  /** Terisi saat LLM gagal dan template lokal dipakai — ditampilkan ke Bos. */
  fallbackReason?: string;
}

const ALLOWED_TOOLS = ['nmap', 'nuclei', 'sqlmap', 'manual'] as const;
type ToolName = (typeof ALLOWED_TOOLS)[number];

function isToolName(value: unknown): value is ToolName {
  return typeof value === 'string' && (ALLOWED_TOOLS as readonly string[]).includes(value);
}

export function buildPlannerPrompt(command: string, agent: AgentDef): string {
  return [
    `You are ${agent.name}, ${agent.role} in a local bug-bounty team.`,
    `Goal: ${agent.goal}`,
    `Backstory: ${agent.backstory}`,
    '',
    'Boss command:',
    command,
    '',
    'Break the command into a safe, ordered scan plan. Reply with JSON ONLY, no other text, in exactly this shape:',
    '{"target": "<hostname or localhost>", "steps": [{"title": "<short step title>", "tool": "nmap" | "nuclei" | "sqlmap" | "manual", "target": "<same target>"}]}',
    'Rules:',
    '- Use only the four tools listed. "manual" is for verification and reporting steps.',
    '- Start with a port scan (nmap) unless the command says otherwise.',
    '- Add a nuclei step when the command mentions XSS, SQLi, or vulnerabilities. Its target must be an http(s) URL, e.g. "http://<host>".',
    '- Add a sqlmap step only when the command mentions SQL injection. Its target must be an http(s) URL WITH a GET parameter, e.g. "http://<host>/search?q=test".',
    '- End with one manual step: verification by the Analyst and a draft report by the Reporter.',
    '- The target must be a single host from the command, or "localhost".',
  ].join('\n');
}

/** Target langkah: nmap/manual pakai host; nuclei/sqlmap pakai URL (dibangun dari host bila LLM tidak memberinya). */
function stepTarget(tool: ToolName, raw: unknown, planTarget: string): string {
  if (tool !== 'nuclei' && tool !== 'sqlmap') return planTarget;
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (candidate) {
    try {
      const u = new URL(candidate);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && isAllowedTarget(u.hostname)) {
        if (tool === 'sqlmap' && !/[?&][^=&]+=[^&]*/.test(u.search)) return `http://${planTarget}/search?q=test`;
        return u.toString();
      }
    } catch {
      // jatuh ke default di bawah
    }
  }
  return tool === 'nuclei' ? `http://${planTarget}` : `http://${planTarget}/search?q=test`;
}

/**
 * Parse output LLM menjadi Plan. Tegas tapi toleran terhadap format:
 * menerima JSON murni maupun JSON di dalam blok ```json. Setelah parse,
 * SEMUA langkah tool dipaksa `requiresApproval: true` di kode (bukan
 * mengandalkan LLM untuk menaatinya) dan target yang tidak lolos
 * `isAllowedTarget` diganti target dari perintah.
 */
export function parsePlanJson(raw: string, command: string): Plan {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('Output Planner bukan JSON (tidak ada objek JSON yang ditemukan).');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Error('Output Planner bukan JSON yang valid.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Output Planner bukan objek JSON.');
  }
  const obj = parsed as Record<string, unknown>;
  const rawSteps = obj.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error('Output Planner tidak berisi steps.');
  }
  const fallbackTarget = planFromCommand(command).target;
  const target = typeof obj.target === 'string' && isAllowedTarget(obj.target) ? obj.target.toLowerCase() : fallbackTarget;
  const steps: PlanStep[] = rawSteps.slice(0, 8).map((s, i) => {
    const step = (s !== null && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    const tool: ToolName = isToolName(step.tool) ? step.tool : 'manual';
    const title = typeof step.title === 'string' && step.title.trim() ? step.title.trim().slice(0, 200) : `Langkah ${i + 1} (${tool})`;
    const templates = tool === 'nuclei' && typeof step.templates === 'string' && step.templates.trim()
      ? step.templates.trim().slice(0, 500)
      : undefined;
    return {
      id: `s${i + 1}`,
      title,
      tool,
      target: stepTarget(tool, step.target, target),
      // Selalu true untuk tool — tidak bisa dinegosiasikan oleh LLM.
      requiresApproval: tool !== 'manual',
      ...(templates ? { templates } : {}),
    };
  });
  return { command, target, steps };
}

/**
 * Tugas Planner: panggil LLM, parse rencananya. Jika LLM gagal (Ollama
 * mati, timeout, output bukan JSON), JATUH ke template lokal Fase 1 dan
 * laporkan alasannya — aplikasi tetap berguna, dan Bos selalu tahu
 * rencana ini dibuat oleh mesin mana.
 */
export async function runPlannerTask(
  command: string,
  llmGenerate: (prompt: string) => Promise<string>,
): Promise<PlannerResult> {
  const planner = TEAM.find((a) => a.id === 'planner') as AgentDef;
  try {
    const raw = await llmGenerate(buildPlannerPrompt(command, planner));
    const plan = parsePlanJson(raw, command);
    return { plan, source: 'llm' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'LLM gagal tanpa pesan.';
    return { plan: planFromCommand(command), source: 'template-fallback', fallbackReason: reason };
  }
}

// ---------------------------------------------------------------------------
// Analyst (Fase 4) — memverifikasi temuan tool dan menyaring false positive.
// Aturan: hanya port TERBUKA dengan bukti yang jadi temuan; port
// closed/filtered bukan temuan; tanpa data versi layanan, JANGAN klaim CVE
// atau kerentanan spesifik. Kalau LLM gagal, analisis lokal berbasis aturan
// (rule-based) dipakai — dengan confidence 'low' dan catatan eksplisit.
// ---------------------------------------------------------------------------

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type Confidence = 'high' | 'medium' | 'low';

export interface Finding {
  title: string;
  severity: Severity;
  confidence: Confidence;
  evidence: string;
  reproduction: string;
  recommendation: string;
}

export interface DiscardedFinding {
  title: string;
  reason: string;
}

export interface ToolResultInput {
  stepId: string;
  tool: string;
  target: string;
  status: string;
  openPorts: OpenPort[];
  nucleiFindings?: NucleiFinding[];
  sqlmapResult?: { vulnerable: boolean; findings: SqlmapFinding[] };
  rawOutput?: string;
}

export interface AnalysisResult {
  findings: Finding[];
  discarded: DiscardedFinding[];
  source: 'llm' | 'template-fallback';
  fallbackReason?: string;
}

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
const CONFIDENCES: Confidence[] = ['high', 'medium', 'low'];

export function buildAnalystPrompt(results: ToolResultInput[], agent: AgentDef): string {
  const lines = results.map((r) => {
    if (r.tool === 'run_nuclei' || r.tool === 'nuclei') {
      const f = (r.nucleiFindings ?? []).map((x) => `${x.templateId} [${x.severity}] ${x.name} at ${x.matchedAt}`).join('; ') || '(tidak ada template yang cocok)';
      return `- nuclei pada ${r.target} [${r.status}]: ${f}`;
    }
    if (r.tool === 'run_sqlmap' || r.tool === 'sqlmap') {
      const s = r.sqlmapResult;
      const f = s?.findings.map((x) => `${x.parameter} is ${x.type} (${x.title})`).join('; ') || '(tidak ada parameter yang terbukti rentan)';
      return `- sqlmap pada ${r.target} [${r.status}]: vulnerable=${s?.vulnerable ?? false}; ${f}`;
    }
    const ports = r.openPorts.length > 0
      ? r.openPorts.map((p) => `${p.port}/${p.protocol} ${p.state} ${p.service}`).join(', ')
      : '(tidak ada port terbuka)';
    return `- ${r.tool} pada ${r.target} [${r.status}]: ${ports}`;
  });
  return [
    `You are ${agent.name}, ${agent.role} in a local bug-bounty team.`,
    `Goal: ${agent.goal}`,
    `Backstory: ${agent.backstory}`,
    '',
    'Tool results to verify:',
    ...lines,
    '',
    'Verify each result as a potential finding. Reply with JSON ONLY, no other text, in exactly this shape:',
    '{"findings": [{"title": "...", "severity": "critical|high|medium|low|info", "confidence": "high|medium|low", "evidence": "what proves it", "reproduction": "how to reproduce", "recommendation": "how to fix"}], "discarded": [{"title": "...", "reason": "why this is not a real finding"}]}',
    'Rules:',
    '- Only OPEN ports with evidence become findings. Closed/filtered ports are not findings.',
    '- A Nuclei template match is evidence of the matched issue — report it with the template severity, confidence medium unless the match proves exploitation.',
    '- A sqlmap "is vulnerable" result is a high severity finding; "not injectable" is NOT a finding — put it in discarded.',
    '- Do NOT invent vulnerabilities or CVE numbers — without service-version data, say what is actually exposed.',
    '- Exposed databases (3306, 5432, 6379, 27017) and cleartext admin protocols (telnet 23, ftp 21) are high severity.',
    '- SSH (22) and HTTP (80/443) exposed to the network are medium at most without further evidence.',
    '- If there are no findings at all, return empty findings and an empty discarded list.',
  ].join('\n');
}

export function parseAnalysisJson(raw: string): { findings: Finding[]; discarded: DiscardedFinding[] } {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Output Analyst bukan JSON.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Error('Output Analyst bukan JSON yang valid.');
  }
  const obj = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const findings: Finding[] = [];
  if (Array.isArray(obj.findings)) {
    for (const f of obj.findings.slice(0, 20)) {
      const item = (f !== null && typeof f === 'object' ? f : {}) as Record<string, unknown>;
      const title = typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '';
      const evidence = typeof item.evidence === 'string' ? item.evidence.trim().slice(0, 500) : '';
      if (!title || !evidence) continue;
      findings.push({
        title,
        severity: SEVERITIES.includes(item.severity as Severity) ? (item.severity as Severity) : 'low',
        confidence: CONFIDENCES.includes(item.confidence as Confidence) ? (item.confidence as Confidence) : 'low',
        evidence,
        reproduction: typeof item.reproduction === 'string' ? item.reproduction.trim().slice(0, 500) : '',
        recommendation: typeof item.recommendation === 'string' ? item.recommendation.trim().slice(0, 500) : '',
      });
    }
  }
  const discarded: DiscardedFinding[] = [];
  if (Array.isArray(obj.discarded)) {
    for (const d of obj.discarded.slice(0, 20)) {
      const item = (d !== null && typeof d === 'object' ? d : {}) as Record<string, unknown>;
      if (typeof item.title === 'string' && typeof item.reason === 'string') {
        discarded.push({ title: item.title.trim().slice(0, 200), reason: item.reason.trim().slice(0, 300) });
      }
    }
  }
  return { findings, discarded };
}

/** Peta port -> (severity, rekomendasi) untuk analisis lokal tanpa LLM. */
const PORT_RULES: Record<number, { severity: Severity; title: string; recommendation: string }> = {
  21: { severity: 'medium', title: 'FTP terbuka (cleartext)', recommendation: 'Nonaktifkan FTP atau ganti ke SFTP; jangan kirim kredensial tanpa enkripsi.' },
  23: { severity: 'high', title: 'Telnet terbuka (cleartext, tanpa enkripsi)', recommendation: 'Nonaktifkan Telnet sepenuhnya; ganti ke SSH.' },
  22: { severity: 'medium', title: 'SSH terbuka ke jaringan', recommendation: 'Batasi akses SSH (firewall / allowlist IP), matikan login password, pakai key + fail2ban.' },
  80: { severity: 'info', title: 'HTTP terbuka', recommendation: 'Pastikan HTTP mengalihkan ke HTTPS dan tidak menyajikan panel admin.' },
  443: { severity: 'info', title: 'HTTPS terbuka', recommendation: 'Periksa konfigurasi TLS dan header keamanan.' },
  3306: { severity: 'high', title: 'MySQL terbuka ke jaringan', recommendation: 'Jangan expose database ke internet; bind ke localhost / jaringan privat + firewall.' },
  5432: { severity: 'high', title: 'PostgreSQL terbuka ke jaringan', recommendation: 'Jangan expose database ke internet; bind ke localhost / jaringan privat + firewall.' },
  6379: { severity: 'high', title: 'Redis terbuka ke jaringan', recommendation: 'Bind Redis ke localhost, aktifkan AUTH + TLS; jangan expose tanpa password.' },
  27017: { severity: 'high', title: 'MongoDB terbuka ke jaringan', recommendation: 'Aktifkan autentikasi, bind ke jaringan privat, jangan expose tanpa password.' },
};

export function analyzeLocally(results: ToolResultInput[]): { findings: Finding[]; discarded: DiscardedFinding[] } {
  const findings: Finding[] = [];
  const discarded: DiscardedFinding[] = [];
  for (const r of results) {
    if (r.status !== 'done') continue;
    for (const p of r.openPorts) {
      const rule = PORT_RULES[p.port];
      findings.push({
        title: rule ? `${rule.title} pada ${r.target}:${p.port}` : `Port ${p.port}/${p.protocol} (${p.service}) terbuka pada ${r.target}`,
        severity: rule?.severity ?? 'info',
        confidence: 'low',
        evidence: `nmap: ${p.port}/${p.protocol} ${p.state} ${p.service} pada ${r.target} (analisis lokal — belum diverifikasi LLM, perlu verifikasi manual).`,
        reproduction: `nmap -Pn -sT -p ${p.port} ${r.target}`,
        recommendation: rule?.recommendation ?? 'Verifikasi layanan apa yang mendengarkan di port ini dan batasi aksesnya bila tidak perlu diekspos.',
      });
    }
    for (const f of r.nucleiFindings ?? []) {
      findings.push({
        title: `${f.name} (${f.templateId}) pada ${f.matchedAt}`,
        severity: SEVERITIES.includes(f.severity as Severity) ? (f.severity as Severity) : 'info',
        confidence: 'medium',
        evidence: `Nuclei: template ${f.templateId} cocok pada ${f.matchedAt} (host ${f.host}).${f.description ? ` ${f.description}` : ''} (analisis lokal — belum diverifikasi LLM).`,
        reproduction: `nuclei -u ${r.target} -t ${f.templateId}`,
        recommendation: 'Periksa hasil template dan perbaiki sesuai panduan template yang cocok.',
      });
    }
    if (r.sqlmapResult?.vulnerable) {
      for (const sf of r.sqlmapResult.findings) {
        findings.push({
          title: `SQL injection pada parameter ${sf.parameter} (${r.target})`,
          severity: 'high',
          confidence: 'medium',
          evidence: `sqlmap: parameter ${sf.parameter} is ${sf.type} — ${sf.title} (analisis lokal — belum diverifikasi LLM).`,
          reproduction: `sqlmap -u "${r.target}" --batch --level=1`,
          recommendation: 'Gunakan parameterized queries / prepared statements; jangan gabungkan input pengguna ke SQL; validasi dan escape input.',
        });
      }
    } else if (r.tool === 'run_sqlmap' || r.tool === 'sqlmap') {
      discarded.push({ title: `SQL injection pada ${r.target}`, reason: 'sqlmap (level 1): tidak ada parameter yang terbukti rentan.' });
    }
  }
  return { findings, discarded };
}

export async function runAnalystTask(
  results: ToolResultInput[],
  llmGenerate: (prompt: string) => Promise<string>,
): Promise<AnalysisResult> {
  const analyst = TEAM.find((a) => a.id === 'analyst') as AgentDef;
  try {
    const raw = await llmGenerate(buildAnalystPrompt(results, analyst));
    const { findings, discarded } = parseAnalysisJson(raw);
    return { findings, discarded, source: 'llm' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'LLM gagal tanpa pesan.';
    const { findings, discarded } = analyzeLocally(results);
    return { findings, discarded, source: 'template-fallback', fallbackReason: reason };
  }
}

// ---------------------------------------------------------------------------
// Reporter (Fase 4) — menyusun DRAF laporan bug bounty format HackerOne.
// Draf saja: pengiriman butuh persetujuan Bos (submit-report = simulasi
// di Fase 4; integrasi API HackerOne opsional di Fase 5).
// ---------------------------------------------------------------------------

export interface ReportResult {
  markdown: string;
  source: 'llm' | 'template-fallback';
  fallbackReason?: string;
}

export function buildReporterPrompt(findings: Finding[], target: string, agent: AgentDef): string {
  const body = findings.length > 0
    ? findings.map((f, i) => `${i + 1}. [${f.severity}/${f.confidence}] ${f.title}\n   Evidence: ${f.evidence}\n   Reproduction: ${f.reproduction}\n   Recommendation: ${f.recommendation}`).join('\n')
    : '(tidak ada temuan terverifikasi)';
  return [
    `You are ${agent.name}, ${agent.role} in a local bug-bounty team.`,
    `Goal: ${agent.goal}`,
    `Backstory: ${agent.backstory}`,
    '',
    `Target: ${target}`,
    'Verified findings:',
    body,
    '',
    'Write a bug bounty report draft in HackerOne format, as Markdown. Reply with the Markdown ONLY, no other text.',
    'Structure: # Title (one clear title) — ## Summary — ## Severity (overall) — ## Steps to Reproduce (numbered, concrete) — ## Impact — ## Remediation — ## Findings (one subsection per finding with its evidence).',
    'Rules: only include verified findings above; do not invent vulnerabilities, CVEs, or impact you cannot support; if there are no findings, say so plainly and recommend next steps.',
  ].join('\n');
}

export function buildReportLocally(findings: Finding[], target: string): string {
  const date = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# Laporan Bug Bounty — ${target}`,
    '',
    `**Target:** ${target}  `,
    `**Tanggal:** ${date}  `,
    `**Status:** DRAF — belum dikirim (dibuat BountySwarm, perlu persetujuan Bos)`,
    '',
    '## Summary',
    '',
  ];
  if (findings.length === 0) {
    lines.push('Pemindaian tidak menemukan port terbuka yang terverifikasi sebagai temuan pada target ini. Tidak ada laporan kerentanan yang diajukan dari hasil ini.');
  } else {
    const top = findings.map((f) => f.severity).sort()[0];
    lines.push(`Ditemukan ${findings.length} temuan terverifikasi pada ${target}. Tingkat keparahan tertinggi: **${top}**.`);
    lines.push('', '## Severity', '', `Overall: **${top}**`, '', '## Steps to Reproduce', '');
    findings.forEach((f, i) => lines.push(`${i + 1}. ${f.reproduction || `Periksa ${f.title}`}`));
    lines.push('', '## Impact', '');
    findings.forEach((f) => lines.push(`- **${f.title}** (${f.severity}): ${f.evidence}`));
    lines.push('', '## Remediation', '');
    findings.forEach((f) => lines.push(`- ${f.recommendation}`));
    lines.push('', '## Findings', '');
    findings.forEach((f) => {
      lines.push(`### ${f.title}`, '', `Severity: ${f.severity} | Confidence: ${f.confidence}`, '', `Evidence: ${f.evidence}`, '', `Reproduction: ${f.reproduction || '-'}`, '', `Recommendation: ${f.recommendation}`, '');
    });
  }
  return lines.join('\n');
}

export async function runReporterTask(
  findings: Finding[],
  target: string,
  llmGenerate: (prompt: string) => Promise<string>,
): Promise<ReportResult> {
  const reporter = TEAM.find((a) => a.id === 'reporter') as AgentDef;
  try {
    const raw = await llmGenerate(buildReporterPrompt(findings, target, reporter));
    const markdown = raw.trim();
    if (markdown.length < 50) throw new Error('Output Reporter terlalu pendek untuk menjadi laporan.');
    return { markdown, source: 'llm' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'LLM gagal tanpa pesan.';
    return { markdown: buildReportLocally(findings, target), source: 'template-fallback', fallbackReason: reason };
  }
}

// ---------------------------------------------------------------------------
// Executor (Fase 3) — satu-satunya agen yang boleh memanggil tool, dan hanya
// setelah Bos menyetujui. Urutan yang ditegakkan di sini (bukan di UI):
//   1. minta persetujuan (main menampilkan dialog ke Bos),
//   2. kalau ditolak -> status 'denied', tool TIDAK dipanggil,
//   3. kalau disetujui -> panggil tool lewat MCP dengan approvalToken,
//   4. kembalikan hasil terstruktur ke pemanggil.
// `requestApproval` dan `callTool` di-inject supaya logika ini bisa diuji
// tanpa Electron, tanpa UI, dan tanpa nmap sungguhan.
// ---------------------------------------------------------------------------

export type ExecutorStatus = 'done' | 'denied' | 'failed' | 'skipped';

export interface ToolCallResult {
  ok: boolean;
  /** Kode error (bila gagal lewat MCP) — diterjemahkan ke bahasa aktif di runExecutorStep. */
  code?: string;
  params?: ErrorParams;
  openPorts?: OpenPort[];
  nucleiFindings?: NucleiFinding[];
  sqlmapResult?: { vulnerable: boolean; findings: SqlmapFinding[] };
  rawOutput?: string;
  error?: string;
}

export interface ExecutorDeps {
  requestApproval(
    step: PlanStep,
    args: NmapArgs | NucleiArgs | SqlmapArgs,
  ): Promise<{ approved: boolean; approvalToken?: string }>;
  callTool(tool: string, args: Record<string, unknown>, approvalToken: string): Promise<ToolCallResult>;
}

export interface ExecutorResult extends ToolCallResult {
  status: ExecutorStatus;
  stepId: string;
}

export async function runExecutorStep(step: PlanStep, deps: ExecutorDeps, lang: Language = 'id'): Promise<ExecutorResult> {
  if (step.tool === 'manual') {
    return { status: 'skipped', stepId: step.id, ok: true };
  }
  let toolName: string;
  let args: NmapArgs | NucleiArgs | SqlmapArgs;
  try {
    if (step.tool === 'nmap') {
      toolName = 'run_nmap';
      args = defaultNmapArgs(step.target);
    } else if (step.tool === 'nuclei') {
      toolName = 'run_nuclei';
      args = defaultNucleiArgs(step.target, step.templates);
    } else if (step.tool === 'sqlmap') {
      toolName = 'run_sqlmap';
      args = defaultSqlmapArgs(step.target);
    } else {
      return { status: 'failed', stepId: step.id, ok: false, error: errorMessage('executor.toolUnavailable', lang, { tool: step.tool }) };
    }
  } catch (err) {
    return { status: 'failed', stepId: step.id, ok: false, error: err instanceof CodedError ? errorMessage(err.code, lang, err.params) : err instanceof Error ? err.message : errorMessage('executor.invalidArgs', lang) };
  }
  const { approved, approvalToken } = await deps.requestApproval(step, args);
  if (!approved || !approvalToken) {
    return { status: 'denied', stepId: step.id, ok: false, error: errorMessage('executor.deniedByBoss', lang) };
  }
  try {
    const result = await deps.callTool(toolName, { ...args }, approvalToken);
    if (!result.ok && result.code) {
      return { status: 'failed', stepId: step.id, ok: false, error: errorMessage(result.code as ErrorCode, lang, result.params) };
    }
    return { status: result.ok ? 'done' : 'failed', stepId: step.id, ...result };
  } catch (err) {
    return { status: 'failed', stepId: step.id, ok: false, error: err instanceof CodedError ? errorMessage(err.code, lang, err.params) : err instanceof Error ? err.message : errorMessage('executor.failedNoMessage', lang) };
  }
}
