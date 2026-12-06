import { describe, it, expect } from 'vitest';
import { buildPlannerPrompt, parsePlanJson, runPlannerTask } from '../src/agents/crew';
import { TEAM } from '../src/agents/team';

const planner = TEAM.find((a) => a.id === 'planner')!;

describe('Crew — Planner task', () => {
  it('prompt carries the agent role/goal and demands JSON only', () => {
    const prompt = buildPlannerPrompt('Pindai localhost', planner);
    expect(prompt).toContain('Planner');
    expect(prompt).toContain('JSON ONLY');
    expect(prompt).toContain('Pindai localhost');
  });

  it('parses clean JSON from the LLM', () => {
    const plan = parsePlanJson(
      JSON.stringify({
        target: 'example.com',
        steps: [
          { title: 'Port scan', tool: 'nmap', target: 'example.com' },
          { title: 'Template scan', tool: 'nuclei', target: 'example.com' },
          { title: 'Verify + report', tool: 'manual', target: 'example.com' },
        ],
      }),
      'Pindai example.com',
    );
    expect(plan.target).toBe('example.com');
    expect(plan.steps[0].tool).toBe('nmap');
    expect(plan.steps[0].requiresApproval).toBe(true);
    expect(plan.steps[2].requiresApproval).toBe(false);
  });

  it('parses JSON wrapped in a markdown fence', () => {
    const plan = parsePlanJson(
      'Here is the plan:\n```json\n{"target": "localhost", "steps": [{"title": "Port scan", "tool": "nmap", "target": "localhost"}]}\n```',
      'Pindai localhost',
    );
    expect(plan.target).toBe('localhost');
    expect(plan.steps).toHaveLength(1);
  });

  it('forces requiresApproval even if the LLM tries to drop it', () => {
    const plan = parsePlanJson(
      JSON.stringify({
        target: 'localhost',
        steps: [{ title: 'Sneaky scan', tool: 'nmap', target: 'localhost', requiresApproval: false }],
      }),
      'Pindai localhost',
    );
    expect(plan.steps[0].requiresApproval).toBe(true);
  });

  it('rejects non-JSON output', () => {
    expect(() => parsePlanJson('Maaf, saya tidak bisa.', 'Pindai localhost')).toThrow(/bukan JSON/);
  });

  it('runPlannerTask returns source=llm when the LLM answers', async () => {
    const res = await runPlannerTask('Pindai localhost untuk port terbuka', async () =>
      JSON.stringify({
        target: 'localhost',
        steps: [{ title: 'Port scan', tool: 'nmap', target: 'localhost' }],
      }),
    );
    expect(res.source).toBe('llm');
    expect(res.plan.target).toBe('localhost');
  });

  it('runPlannerTask falls back to the local template when the LLM fails', async () => {
    const res = await runPlannerTask('Pindai localhost untuk port terbuka', async () => {
      throw new Error('fetch failed');
    });
    expect(res.source).toBe('template-fallback');
    expect(res.fallbackReason).toMatch(/fetch failed/);
    expect(res.plan.steps[0].tool).toBe('nmap');
  });

  it('runPlannerTask falls back when the LLM returns garbage', async () => {
    const res = await runPlannerTask('Pindai localhost', async () => 'bukan json sama sekali');
    expect(res.source).toBe('template-fallback');
    expect(res.fallbackReason).toMatch(/bukan JSON/);
  });
});
