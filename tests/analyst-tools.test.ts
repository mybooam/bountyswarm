import { describe, it, expect } from 'vitest';
import { analyzeLocally, type ToolResultInput } from '../src/agents/crew';

const NUCLEI_INPUT: ToolResultInput = {
  stepId: 's2',
  tool: 'run_nuclei',
  target: 'http://localhost:8080',
  status: 'done',
  openPorts: [],
  nucleiFindings: [
    { templateId: 'http/missing-security-headers', name: 'Missing Security Headers', severity: 'medium', matchedAt: 'http://localhost:8080/', host: 'http://localhost:8080' },
  ],
};

const SQLMAP_VULN: ToolResultInput = {
  stepId: 's3',
  tool: 'run_sqlmap',
  target: 'http://localhost:8080/cari?q=1',
  status: 'done',
  openPorts: [],
  sqlmapResult: {
    vulnerable: true,
    findings: [{ parameter: 'q (GET)', type: 'boolean-based blind', title: 'AND boolean-based blind - WHERE or HAVING clause' }],
  },
};

const SQLMAP_CLEAN: ToolResultInput = {
  ...SQLMAP_VULN,
  sqlmapResult: { vulnerable: false, findings: [] },
};

describe('Analyst (local) — nuclei & sqlmap', () => {
  it('turns a nuclei match into a medium-confidence finding', () => {
    const { findings } = analyzeLocally([NUCLEI_INPUT]);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('medium');
    expect(findings[0].confidence).toBe('medium');
    expect(findings[0].title).toContain('Missing Security Headers');
  });

  it('turns a sqlmap vulnerable parameter into a high finding', () => {
    const { findings } = analyzeLocally([SQLMAP_VULN]);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe('high');
    expect(findings[0].title).toContain('SQL injection');
    expect(findings[0].recommendation).toMatch(/parameterized queries/);
  });

  it('discards (not a finding) when sqlmap finds nothing injectable', () => {
    const { findings, discarded } = analyzeLocally([SQLMAP_CLEAN]);
    expect(findings).toEqual([]);
    expect(discarded).toHaveLength(1);
    expect(discarded[0].reason).toMatch(/tidak ada parameter yang terbukti rentan/);
  });

  it('combines nmap + nuclei + sqlmap findings in one analysis', () => {
    const { findings } = analyzeLocally([
      { stepId: 's1', tool: 'run_nmap', target: 'localhost', status: 'done', openPorts: [{ port: 5432, protocol: 'tcp', state: 'open', service: 'postgresql' }] },
      NUCLEI_INPUT,
      SQLMAP_VULN,
    ]);
    expect(findings).toHaveLength(3);
  });
});
