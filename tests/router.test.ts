import { describe, it, expect } from 'vitest';
import { routeGenerate, AllProvidersFailedError } from '../src/llm/router';

describe('LLM router fallback', () => {
  it('uses the first provider when it succeeds', async () => {
    const res = await routeGenerate('hi', { priority: ['gemini', 'ollama'] }, async (p) => `from-${p}`);
    expect(res).toEqual({ provider: 'gemini', text: 'from-gemini' });
  });

  it('falls back to the next provider on rate-limit / error', async () => {
    const res = await routeGenerate(
      'hi',
      { priority: ['gemini', 'deepseek', 'ollama'] },
      async (p) => {
        if (p === 'gemini') throw new Error('429 rate limit');
        if (p === 'deepseek') throw new Error('timeout');
        return `from-${p}`;
      },
    );
    expect(res.provider).toBe('ollama');
  });

  it('throws a clear error when every provider fails', async () => {
    await expect(
      routeGenerate('hi', { priority: ['gemini', 'ollama'] }, async () => {
        throw new Error('down');
      }),
    ).rejects.toBeInstanceOf(AllProvidersFailedError);
  });
});
