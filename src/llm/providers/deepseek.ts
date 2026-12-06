/**
 * Provider DeepSeek — API OpenAI-compatible (murah, reasoning bagus).
 * Tanpa key tersimpan -> LlmNotConfiguredError (router lanjut ke cadangan).
 */
import type { LlmProvider } from '../router';
import { LlmNotConfiguredError } from '../router';
import { postJson } from './http';

export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';

export function resolveDeepseekModel(explicit?: string): string {
  return explicit?.trim() || process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL;
}

export const deepseekProvider: LlmProvider = {
  id: 'deepseek',
  async generate(prompt, apiKey, opts = {}) {
    if (!apiKey) throw new LlmNotConfiguredError('deepseek');
    const model = resolveDeepseekModel(opts.model);
    const data = (await postJson(
      'deepseek',
      'https://api.deepseek.com/chat/completions',
      { Authorization: `Bearer ${apiKey}` },
      {
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: opts.temperature ?? 0.2,
        max_tokens: opts.maxTokens ?? 1024,
      },
    )) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new Error('DeepSeek mengembalikan respons kosong.');
    return text;
  },
};
