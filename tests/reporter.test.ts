import { describe, it, expect } from 'vitest';
import { buildReportLocally, runReporterTask, type Finding } from '../src/agents/crew';

const FINDINGS: Finding[] = [
  {
    title: 'PostgreSQL terbuka ke jaringan pada localhost:5432',
    severity: 'high',
    confidence: 'low',
    evidence: 'nmap: 5432/tcp open postgresql',
    reproduction: 'nmap -Pn -sT -p 5432 localhost',
    recommendation: 'Bind ke localhost / jaringan privat.',
  },
];

describe('Reporter', () => {
  it('local template contains every finding + HackerOne sections', () => {
    const md = buildReportLocally(FINDINGS, 'localhost');
    expect(md).toContain('# Laporan Bug Bounty — localhost');
    expect(md).toContain('## Steps to Reproduce');
    expect(md).toContain('## Impact');
    expect(md).toContain('## Remediation');
    expect(md).toContain('5432');
    expect(md).toContain('DRAF');
  });

  it('local template states plainly when there are no findings', () => {
    const md = buildReportLocally([], 'localhost');
    expect(md).toContain('tidak menemukan port terbuka');
  });

  it('runReporterTask uses the LLM when it answers', async () => {
    const res = await runReporterTask(FINDINGS, 'localhost', async () => '# Bug Bounty Report\n\n' + 'x'.repeat(100));
    expect(res.source).toBe('llm');
    expect(res.markdown).toContain('# Bug Bounty Report');
  });

  it('runReporterTask falls back to the local template when the LLM fails', async () => {
    const res = await runReporterTask(FINDINGS, 'localhost', async () => {
      throw new Error('rate limit');
    });
    expect(res.source).toBe('template-fallback');
    expect(res.markdown).toContain('## Steps to Reproduce');
    expect(res.fallbackReason).toMatch(/rate limit/);
  });

  it('runReporterTask falls back when the LLM returns a too-short draft', async () => {
    const res = await runReporterTask(FINDINGS, 'localhost', async () => 'ok');
    expect(res.source).toBe('template-fallback');
  });
});
