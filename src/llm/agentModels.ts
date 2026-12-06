/**
 * Prioritas provider per agen — dibaca dari `TEAM.modelPriority`
 * (mis. Planner: ['gemini:free', 'ollama:local']).
 * Entri yang bukan provider LLM (mis. 'codex:cli') dilewati.
 * Selalu ada Ollama sebagai cadangan terakhir bila belum tercantum —
 * model lokal tidak butuh kunci dan tidak kena rate limit.
 */
import { TEAM, type AgentId } from '../agents/team';
import type { ProviderId } from './router';

const KNOWN: Record<string, ProviderId> = {
  gemini: 'gemini',
  deepseek: 'deepseek',
  ollama: 'ollama',
  claude: 'claude',
};

export function priorityFor(agentId: AgentId): ProviderId[] {
  const agent = TEAM.find((a) => a.id === agentId);
  const out: ProviderId[] = [];
  for (const entry of agent?.modelPriority ?? []) {
    const name = entry.split(':')[0]?.toLowerCase() ?? '';
    const provider = KNOWN[name];
    if (provider && !out.includes(provider)) out.push(provider);
  }
  if (!out.includes('ollama')) out.push('ollama');
  return out;
}
