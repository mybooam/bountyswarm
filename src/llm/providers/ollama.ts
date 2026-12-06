/**
 * Provider Ollama — model lokal, tanpa API key, tanpa biaya.
 * Berbicara ke Ollama HTTP API di 127.0.0.1:11434 (bukan paket `ollama` —
 * `fetch` bawaan Node sudah cukup, satu dependensi lebih sedikit).
 *
 * Prasyarat di mesin Bos (bukan di sandbox ini — Ollama belum terpasang
 * di sini, lihat README § Fase 2):
 *   curl -fsSL https://ollama.com/install.sh | sh
 *   ollama serve            # atau biarkan berjalan sebagai service
 *   ollama pull llama3.1:8b # model default; ganti via env OLLAMA_MODEL
 */
import type { LlmProvider } from '../router';

export const DEFAULT_OLLAMA_MODEL = 'llama3.1:8b';
export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

export function resolveOllamaModel(): string {
  return process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL;
}

export function resolveOllamaBaseUrl(): string {
  return process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL;
}

export class OllamaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OllamaError';
  }
}

function toErrorMessage(err: unknown, model: string): string {
  if (err instanceof OllamaError) return err.message;
  const msg = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|fetch failed|Failed to fetch/i.test(msg)) {
    return (
      'Tidak bisa terhubung ke Ollama di 127.0.0.1:11434. ' +
      'Jalankan `ollama serve` di mesin ini, lalu coba lagi.'
    );
  }
  if (/timed out/i.test(msg)) {
    return `Ollama kehabisan waktu (${model} mungkin masih memuat di CPU — coba lagi).`;
  }
  return `Ollama error: ${msg}`;
}

async function postJson(url: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new OllamaError(`Ollama mengembalikan respons bukan-JSON (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      const detail = (data as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      if (res.status === 404 && /model/i.test(detail)) {
        throw new OllamaError(
          `Model tidak ditemukan di Ollama: ${detail}. Jalankan \`ollama pull <model>\` dulu (model aktif: ${resolveOllamaModel()}).`,
        );
      }
      throw new OllamaError(`Ollama HTTP ${res.status}: ${detail}`);
    }
    return data;
  } catch (err) {
    if (err instanceof OllamaError) throw err;
    throw new OllamaError(toErrorMessage(err, resolveOllamaModel()));
  } finally {
    clearTimeout(timer);
  }
}

export const ollamaProvider: LlmProvider = {
  id: 'ollama',
  async generate(prompt, _apiKey, opts = {}) {
    const model = opts.model?.trim() || resolveOllamaModel();
    const data = (await postJson(`${resolveOllamaBaseUrl()}/api/generate`, {
      model,
      prompt,
      stream: false,
      options: {
        temperature: opts.temperature ?? 0.2,
        num_predict: opts.maxTokens ?? 1024,
      },
    }, 180_000)) as { response?: unknown };
    if (typeof data.response !== 'string' || !data.response.trim()) {
      throw new OllamaError('Ollama mengembalikan respons kosong.');
    }
    return data.response;
  },
};

/** Dipakai UI + main untuk menampilkan status Ollama (model terpasang, dll). */
export async function checkOllamaStatus(): Promise<{
  available: boolean;
  models: string[];
  model: string;
  error?: string;
}> {
  const model = resolveOllamaModel();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5_000);
    try {
      const res = await fetch(`${resolveOllamaBaseUrl()}/api/tags`, { signal: ctrl.signal });
      if (!res.ok) return { available: false, models: [], model, error: `Ollama HTTP ${res.status}` };
      const data = (await res.json()) as { models?: { name?: string }[] };
      return { available: true, models: (data.models ?? []).map((m) => m.name ?? '').filter(Boolean), model };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { available: false, models: [], model, error: toErrorMessage(err, model) };
  }
}
