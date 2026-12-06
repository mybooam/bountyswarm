import { describe, it, expect } from 'vitest';
import { planFromCommand } from '../src/agents/team';

describe('Planner (Phase 1, local template)', () => {
  it('always starts with an approval-gated nmap step', () => {
    const plan = planFromCommand('Pindai localhost untuk port terbuka');
    expect(plan.target).toBe('localhost');
    expect(plan.steps[0].tool).toBe('nmap');
    expect(plan.steps[0].requiresApproval).toBe(true);
  });

  it('adds nuclei + sqlmap steps when the command asks for XSS/SQLi', () => {
    const plan = planFromCommand('Pindai example.com untuk XSS dan SQLi, verifikasi, lalu buat draf laporan HackerOne.');
    expect(plan.steps.map((s) => s.tool)).toContain('nuclei');
    expect(plan.steps.map((s) => s.tool)).toContain('sqlmap');
    expect(plan.steps.every((s) => s.tool === 'manual' || s.requiresApproval)).toBe(true);
  });
});
