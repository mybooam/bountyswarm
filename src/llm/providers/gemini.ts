/**
 * Provider Gemini — free tier (Google AI Studio).
 * REST v1beta `generateContent`, kunci dikirim lewat header
 * `x-goog-api-key` (bukan query string — supaya key tidak bocor ke log).
 * Tanpa key tersimpan -> LlmNotConfiguredError (router lanjut ke cadangan).
 */
import type { LlmProvider } from '../router';
import { LlmNotConfiguredError } from '../router';
import { postJson } from './http';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export function resolveGeminiModel(explicit?: string): string {
  return explicit?.trim() || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export const geminiProvider: LlmProvider = {
  id: 'gemini',
  async generate(prompt, apiKey, opts = {}) {
    if (!apiKey) throw new LlmNotConfiguredError('gemini');
    const model = resolveGeminiModel(opts.model);
    const data = (await postJson(
      'gemini',
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': apiKey },
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: opts.temperature ?? 0.2, maxOutputTokens: opts.maxTokens ?? 1024 },
      },
    )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    if (!text.trim()) throw new Error('Gemini mengembalikan respons kosong.');
    return text;
  },
};
