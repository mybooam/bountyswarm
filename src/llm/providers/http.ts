/**
 * Helper HTTP bersama untuk provider cloud (Gemini / DeepSeek / Claude).
 * - Timeout via AbortController (default 90 detik).
 * - Error HTTP diterjemahkan jadi pesan yang menjelaskan apakah ini
 *   rate limit (router akan mencoba cadangan) atau kesalahan lain.
 * - Kunci API TIDAK PERNAH ditulis ke log / pesan error.
 */
export class ProviderHttpError extends Error {
  constructor(
    public readonly provider: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

export async function postJson(
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = 90_000,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new ProviderHttpError(provider, res.status, `${provider} mengembalikan respons bukan-JSON (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      const detail =
        (data as { error?: { message?: string } | string } | null)?.error instanceof Object
          ? ((data as { error?: { message?: string } })?.error?.message ?? '')
          : typeof (data as { error?: unknown })?.error === 'string'
            ? ((data as { error?: string }).error as string)
            : '';
      if (res.status === 429) {
        throw new ProviderHttpError(provider, 429, `${provider} rate limit (429)${detail ? `: ${detail}` : ''} — router akan mencoba model cadangan.`);
      }
      if (res.status === 401 || res.status === 403) {
        throw new ProviderHttpError(provider, res.status, `${provider} menolak API key (HTTP ${res.status}). Periksa key yang tersimpan di Pengaturan.`);
      }
      throw new ProviderHttpError(provider, res.status, `${provider} HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.`);
    }
    return data;
  } catch (err) {
    if (err instanceof ProviderHttpError) throw err;
    const msg = err instanceof Error ? err.message : 'unknown';
    if (/timed out/i.test(msg)) throw new ProviderHttpError(provider, 0, `${provider} kehabisan waktu (${timeoutMs / 1000} detik).`);
    throw new ProviderHttpError(provider, 0, `${provider} tidak terjangkau: ${msg.slice(0, 200)}`);
  } finally {
    clearTimeout(timer);
  }
}
