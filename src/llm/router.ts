/**
 * LLM Router — Free Tier First, Paid Fallback.
 * Antarmuka seragam `generate(prompt, options)`; di baliknya router
 * mencoba provider sesuai urutan prioritas agen, dan berpindah ke
 * cadangan saat rate-limit / error. Kunci TIDAK PERNAH di-hardcode —
 * provider menerima kunci dari KeyVault (main process) saat dipanggil.
 *
 * Fase 1: stub yang jujur — `generate()` melempar NotConfigured sampai
 * Fase 2 menghubungkan provider pertama (Gemini free / Ollama lokal).
 * Routing + fallback-nya sudah bisa diuji unit tanpa kunci sungguhan.
 */
export type ProviderId = 'gemini' | 'deepseek' | 'ollama' | 'claude';

export interface GenerateOptions {
  /** Urutan coba, mis. ['gemini', 'ollama'] untuk Planner. */
  priority: ProviderId[];
  maxTokens?: number;
  temperature?: number;
}

export interface LlmProvider {
  id: ProviderId;
  generate(prompt: string, apiKey: string | null, opts: { maxTokens?: number; temperature?: number; model?: string }): Promise<string>;
}

export class LlmNotConfiguredError extends Error {
  constructor(provider: ProviderId) {
    super(`Provider ${provider} belum dikonfigurasi (Fase 2). Simpan API key di Pengaturan, atau jalankan Ollama lokal.`);
    this.name = 'LlmNotConfiguredError';
  }
}

export class AllProvidersFailedError extends Error {
  constructor(public readonly attempts: { provider: ProviderId; error: string }[]) {
    super(`Semua provider gagal: ${attempts.map((a) => `${a.provider} (${a.error})`).join('; ')}`);
    this.name = 'AllProvidersFailedError';
  }
}

/**
 * Pure routing logic — bisa diuji tanpa Electron / jaringan.
 * `tryProvider` di-inject supaya unit test bisa memalsukan sukses/gagal.
 */
export async function routeGenerate(
  prompt: string,
  opts: GenerateOptions,
  tryProvider: (provider: ProviderId, prompt: string) => Promise<string>,
): Promise<{ provider: ProviderId; text: string }> {
  const attempts: { provider: ProviderId; error: string }[] = [];
  for (const provider of opts.priority) {
    try {
      const text = await tryProvider(provider, prompt);
      return { provider, text };
    } catch (err) {
      attempts.push({ provider, error: err instanceof Error ? err.message : 'unknown error' });
      // Lanjut ke cadangan — JANGAN berhenti di provider pertama yang gagal.
    }
  }
  throw new AllProvidersFailedError(attempts);
}
