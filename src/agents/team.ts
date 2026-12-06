/**
 * Tim AI 4-agen — definisi (CrewAI-style, tanpa dependensi CrewAI di Fase 1).
 * Fase 1: hanya Planner yang punya logika — `planFromCommand()` memakai
 * template lokal deterministik supaya alur perintah → rencana bisa diuji
 * end-to-end tanpa LLM. Fase 2 mengganti isinya dengan panggilan LLM
 * lewat `src/llm/router.ts`; role/goal/backstory di bawah TIDAK berubah.
 *
 * Aturan tim (berlaku di semua fase):
 *  - Executor TIDAK PERNAH menjalankan tool ofensif tanpa persetujuan
 *    eksplisit Bos di UI (lihat `requiresApproval` di setiap step).
 *  - Analyst menyaring false positive sebelum Reporter menulis laporan.
 *  - Reporter hanya membuat DRAF — pengiriman butuh persetujuan Bos.
 */
import type { Plan, PlanStep } from '../../electron/preload';

export type AgentId = 'planner' | 'executor' | 'analyst' | 'reporter';
export type AgentStatus = 'idle' | 'working' | 'waiting-approval' | 'done';

export interface AgentDef {
  id: AgentId;
  name: string;
  role: string;
  goal: string;
  backstory: string;
  /** Model prioritas (Free Tier First) — lihat `src/llm/router.ts`. */
  modelPriority: string[];
}

export const TEAM: AgentDef[] = [
  {
    id: 'planner',
    name: 'Planner',
    role: 'Strategist',
    goal: 'Memecah perintah Bos menjadi rencana pemindaian yang aman, berurutan, dan dalam scope.',
    backstory:
      'Perencana operasi bug bounty senior. Ia tidak pernah memasukkan target di luar scope, dan selalu menandai langkah ofensif sebagai butuh persetujuan.',
    modelPriority: ['gemini:free', 'ollama:local'],
  },
  {
    id: 'executor',
    name: 'Executor',
    role: 'Tool Executor',
    goal: 'Menjalankan tool (Nmap, Nuclei, SQLMap) via MCP — hanya setelah Bos menyetujui.',
    backstory:
      'Operator tool yang disiplin. Ia menolak menjalankan perintah apa pun tanpa token persetujuan yang valid dari UI Bos.',
    modelPriority: ['deepseek:cheap', 'codex:cli'],
  },
  {
    id: 'analyst',
    name: 'Analyst',
    role: 'Validator',
    goal: 'Menganalisis output tool, memverifikasi kerentanan, menyaring false positive.',
    backstory:
      'Analis yang skeptis. Sebuah temuan bukan kerentanan sampai bisa direproduksi — ia membuang false positive tanpa ragu.',
    modelPriority: ['deepseek:reasoning', 'ollama:local'],
  },
  {
    id: 'reporter',
    name: 'Reporter',
    role: 'Report Writer',
    goal: 'Menyusun draf laporan bug bounty sesuai format platform (HackerOne, dll.).',
    backstory:
      'Penulis laporan yang rapi. Ia menulis draf yang bisa dikirim, lengkap dengan langkah reproduksi dan dampak — tapi tidak pernah mengirim sendiri.',
    modelPriority: ['claude:credit', 'gemini:free'],
  },
];

/** Ekstrak target paling mungkin dari perintah Bos (heuristik lokal Fase 1). */
function extractTarget(command: string): string {
  const m = command.match(/(?:pindai|scan|periksa|uji|test)\s+([a-z0-9.-]+)/i) ?? command.match(/\b([a-z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)\b/i);
  return m?.[1]?.toLowerCase() ?? 'localhost';
}

/**
 * Planner Fase 1 — deterministik, tanpa LLM.
 * Kata kunci perintah → langkah. Semua langkah tool ditandai
 * `requiresApproval: true`. Fase 2: LLM memilih urutan + tool.
 */
export function planFromCommand(command: string): Plan {
  const target = extractTarget(command);
  const lower = command.toLowerCase();
  const steps: PlanStep[] = [{ id: 's1', title: `Port scan ${target}`, tool: 'nmap', target, requiresApproval: true }];

  if (lower.includes('xss') || lower.includes('sqli') || lower.includes('sql') || lower.includes('nuclei') || lower.includes('vuln') || lower.includes('kerentanan')) {
    steps.push({ id: 's2', title: `Template scan ${target} (Nuclei)`, tool: 'nuclei', target: `http://${target}`, requiresApproval: true, templates: 'http/technologies' });
  }
  if (lower.includes('sqli') || lower.includes('sql')) {
    steps.push({ id: 's3', title: `Uji injeksi SQL pada ${target}`, tool: 'sqlmap', target: `http://${target}/search?q=test`, requiresApproval: true });
  }
  steps.push({ id: `s${steps.length + 1}`, title: 'Verifikasi temuan (Analyst) + draf laporan (Reporter)', tool: 'manual', target, requiresApproval: false });
  return { command, target, steps };
}
