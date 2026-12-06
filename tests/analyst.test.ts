import { describe, it, expect } from 'vitest';
import {
  parseAnalysisJson,
  analyzeLocally,
  runAnalystTask,
  type ToolResultInput,
} from '../src/agents/crew';

const INPUT: ToolResultInput[] = [
  {
    stepId: 's1',
    tool: 'run_nmap',
    target: 'localhost',
    status: 'done',
    openPorts: [
      { port: 22, protocol: 'tcp', state: 'open', service: 'ssh' },
      { port: 5432, protocol: 'tcp', state: 'open', service: 'postgresql' },
    ],
  },
];

describe('Analyst', () => {
  it('parses LLM findings and normalizes enums', () => {
    const { findings, discarded } = parseAnalysisJson(
      JSON.stringify({
        findings: [
          { title: 'PostgreSQL exposed', severity: 'high', confidence: 'medium', evidence: '5432 open', reproduction: 'nmap -p 5432', recommendation: 'Bind to localhost' },
          { title: 'Bogus', severity: 'ultra', confidence: 'certain', evidence: 'x' },
          { title: '', evidence: '' },
        ],
        discarded: [{ title: 'Port 80', reason: 'just a web server' }],
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings[0].severity).toBe('high');
    expect(findings[1].severity).toBe('low');
    expect(findings[1].confidence).toBe('low');
    expect(discarded).toHaveLength(1);
  });

  it('rejects non-JSON output', () => {
    expect(() => parseAnalysisJson('bukan json')).toThrow(/bukan JSON/);
  });

  it('local analysis flags exposed databases high, ssh medium, unknown ports info', () => {
    const { findings } = analyzeLocally(INPUT);
    expect(findings).toHaveLength(2);
    const pg = findings.find((f) => f.title.includes('5432'));
    expect(pg?.severity).toBe('high');
    expect(pg?.confidence).toBe('low');
    const ssh = findings.find((f) => f.title.includes('22'));
    expect(ssh?.severity).toBe('medium');
  });

  it('local analysis returns no findings when nothing is open', () => {
    const { findings } = analyzeLocally([{ ...INPUT[0], openPorts: [] }]);
    expect(findings).toEqual([]);
  });

  it('runAnalystTask uses the LLM when it answers', async () => {
    const res = await runAnalystTask(INPUT, async () =>
      JSON.stringify({
        findings: [{ title: 'SSH exposed', severity: 'medium', confidence: 'high', evidence: '22 open', reproduction: 'ssh localhost', recommendation: 'Restrict it' }],
        discarded: [],
      }),
    );
    expect(res.source).toBe('llm');
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0].confidence).toBe('high');
  });

  it('runAnalystTask falls back to local rules when the LLM fails', async () => {
    const res = await runAnalystTask(INPUT, async () => {
      throw new Error('fetch failed');
    });
    expect(res.source).toBe('template-fallback');
    expect(res.findings).toHaveLength(2);
    expect(res.fallbackReason).toMatch(/fetch failed/);
  });
});
