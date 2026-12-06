/**
 * Registry provider + `generateText()` — penghubung router dan provider.
 *
 * Fase 2: hanya `ollama` yang terhubung (model lokal, tanpa kunci).
 * `gemini` / `deepseek` / `claude` tetap melempar LlmNotConfiguredError
 * sampai Fase 4 — router akan melewatinya dan mencoba cadangan
 * berikutnya, persis seperti yang diuji di tests/router.test.ts.
 *
 * `getApiKey` di-inject dari main process (KeyVault) supaya modul ini
 * tetap bisa diuji tanpa Electron.
 */
import { routeGenerate, type GenerateOptions, type ProviderId } from './router';
import { geminiProvider } from './providers/gemini';
import { deepseekProvider } from './providers/deepseek';
import { ollamaProvider } from './providers/ollama';
import { claudeProvider } from './providers/claude';
import type { LlmProvider } from './router';

export const PROVIDERS: Record<ProviderId, LlmProvider> = {
  gemini: geminiProvider,
  deepseek: deepseekProvider,
  ollama: ollamaProvider,
  claude: claudeProvider,
};

export interface GenerateTextOptions extends GenerateOptions {
  /** Model untuk provider yang mendukungnya (mis. Ollama). */
  model?: string;
  /** Dipanggil hanya untuk provider yang butuh kunci; Ollama mengabaikannya. */
  getApiKey?: (provider: ProviderId) => Promise<string | null>;
}

export async function generateText(
  prompt: string,
  opts: GenerateTextOptions,
): Promise<{ provider: ProviderId; text: string }> {
  return routeGenerate(prompt, opts, async (provider) => {
    const apiKey = provider === 'ollama' ? null : await (opts.getApiKey?.(provider) ?? null);
    return PROVIDERS[provider].generate(prompt, apiKey, {
      maxTokens: opts.maxTokens,
      temperature: opts.temperature,
      // Model eksplisit hanya untuk Ollama — provider cloud memakai model
      // default-nya sendiri (env GEMINI_MODEL / DEEPSEEK_MODEL / CLAUDE_MODEL).
      model: provider === 'ollama' ? opts.model : undefined,
    });
  });
}
