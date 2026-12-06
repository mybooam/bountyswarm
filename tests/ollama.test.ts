import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ollamaProvider, checkOllamaStatus, DEFAULT_OLLAMA_MODEL } from '../src/llm/providers/ollama';

const okResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('Ollama provider', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns the response text on success', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      okResponse({ response: '{"target":"localhost","steps":[]}' }),
    );
    const text = await ollamaProvider.generate('hi', null, { model: 'test-model' });
    expect(text).toContain('localhost');
    const [, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('test-model');
    expect(body.stream).toBe(false);
  });

  it('uses the default model when none is given', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(okResponse({ response: 'ok' }));
    await ollamaProvider.generate('hi', null, {});
    const body = JSON.parse(String((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body));
    expect(body.model).toBe(DEFAULT_OLLAMA_MODEL);
  });

  it('explains clearly when Ollama is not running', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fetch failed'));
    await expect(ollamaProvider.generate('hi', null, {})).rejects.toThrow(/ollama serve/);
  });

  it('explains a missing model with the pull command', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      okResponse({ error: 'model "llama3.1:8b" not found' }, 404),
    );
    await expect(ollamaProvider.generate('hi', null, {})).rejects.toThrow(/ollama pull/);
  });

  it('checkOllamaStatus lists installed models', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
      okResponse({ models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5:7b' }] }),
    );
    const status = await checkOllamaStatus();
    expect(status.available).toBe(true);
    expect(status.models).toEqual(['llama3.1:8b', 'qwen2.5:7b']);
  });

  it('checkOllamaStatus reports unavailable instead of throwing', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fetch failed'));
    const status = await checkOllamaStatus();
    expect(status.available).toBe(false);
    expect(status.error).toMatch(/ollama serve/);
  });
});
