/**
 * Provider Claude — dipakai Reporter bila ada kredit (opsional).
 * Tanpa key tersimpan -> LlmNotConfiguredError (router lanjut ke cadangan).
 */
import type { LlmProvider } from '../router';
import { LlmNotConfiguredError } from '../router';
import { postJson } from './http';

export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-4-5';

export function resolveClaudeModel(explicit?: string): string {
  return explicit?.trim() || process.env.CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_MODEL;
}

export const claudeProvider: LlmProvider = {
  id: 'claude',
  async generate(prompt, apiKey, opts = {}) {
    if (!apiKey) throw new LlmNotConfiguredError('claude');
    const model = resolveClaudeModel(opts.model);
    const data = (await postJson(
      'claude',
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      {
        model,
        max_tokens: opts.maxTokens ?? 1024,
        messages: [{ role: 'user', content: prompt }],
      },
    )) as { content?: { type?: string; text?: string }[] };
    const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
    if (!text.trim()) throw new Error('Claude mengembalikan respons kosong.');
    return text;
  },
};
