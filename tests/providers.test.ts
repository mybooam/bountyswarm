import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { geminiProvider } from '../src/llm/providers/gemini';
import { deepseekProvider } from '../src/llm/providers/deepseek';
import { claudeProvider } from '../src/llm/providers/claude';
import { LlmNotConfiguredError } from '../src/llm/router';

function mockFetchOnce(body: unknown, status = 200) {
  (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );
}

describe('Cloud providers (fetch-based, mocked HTTP)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('gemini parses generateContent candidates', async () => {
    mockFetchOnce({ candidates: [{ content: { parts: [{ text: 'halo ' }, { text: 'dunia' }] } }] });
    const text = await geminiProvider.generate('hi', 'key-123', {});
    expect(text).toBe('halo dunia');
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('generativelanguage.googleapis.com');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('key-123');
    expect(url).not.toContain('key-123');
  });

  it('gemini without a key throws NotConfigured (router falls back)', async () => {
    await expect(geminiProvider.generate('hi', null, {})).rejects.toBeInstanceOf(LlmNotConfiguredError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gemini 429 surfaces as a rate-limit error', async () => {
    mockFetchOnce({ error: { message: 'Quota exceeded' } }, 429);
    await expect(geminiProvider.generate('hi', 'key-123', {})).rejects.toThrow(/rate limit/);
  });

  it('deepseek parses chat completions + sends Bearer auth', async () => {
    mockFetchOnce({ choices: [{ message: { content: 'jawaban deepseek' } }] });
    const text = await deepseekProvider.generate('hi', 'ds-key', {});
    expect(text).toBe('jawaban deepseek');
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ds-key');
  });

  it('deepseek without a key throws NotConfigured', async () => {
    await expect(deepseekProvider.generate('hi', null, {})).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });

  it('claude parses text blocks + sends x-api-key', async () => {
    mockFetchOnce({ content: [{ type: 'text', text: 'laporan claude' }] });
    const text = await claudeProvider.generate('hi', 'sk-ant-key', {});
    expect(text).toBe('laporan claude');
    const [, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-key');
  });

  it('claude 401 explains the key was rejected', async () => {
    mockFetchOnce({ error: { message: 'invalid x-api-key' } }, 401);
    await expect(claudeProvider.generate('hi', 'bad-key', {})).rejects.toThrow(/menolak API key/);
  });
});
