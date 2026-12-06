import { describe, it, expect } from 'vitest';
import { priorityFor } from '../src/llm/agentModels';

describe('priorityFor — per-agent provider order', () => {
  it('planner tries gemini first, then ollama', () => {
    expect(priorityFor('planner')).toEqual(['gemini', 'ollama']);
  });

  it('analyst tries deepseek first, then ollama', () => {
    expect(priorityFor('analyst')).toEqual(['deepseek', 'ollama']);
  });

  it('reporter tries claude, then gemini, then ollama', () => {
    expect(priorityFor('reporter')).toEqual(['claude', 'gemini', 'ollama']);
  });

  it('executor has no codex entry — ollama is the fallback', () => {
    expect(priorityFor('executor')).toEqual(['deepseek', 'ollama']);
  });
});
