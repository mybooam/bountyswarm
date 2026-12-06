import { describe, it, expect } from 'vitest';
import { formatFindingCopy, type FindingContext } from '../src/history/findingDetail';
import type { Finding } from '../src/agents/crew';

const finding: Finding = {
  title: 'Port 22 terbuka',
  severity: 'medium',
  confidence: 'high',
  evidence: 'nmap: 22/tcp open ssh',
  reproduction: 'nmap -p 22 127.0.0.1',
  recommendation: 'Batasi akses SSH.',
};

const fullCtx: FindingContext = {
  target: '127.0.0.1',
  program: 'acme',
  scannedAt: new Date('2026-12-05T10:00:00Z').getTime(),
  source: 'llm',
  scheduled: true,
  tools: ['nmap', 'nuclei'],
};

describe('formatFindingCopy', () => {
  it('konteks lengkap: semua baris + ketiga bagian', () => {
    const text = formatFindingCopy(finding, fullCtx);
    expect(text).toContain('Temuan: Port 22 terbuka');
    expect(text).toContain('Severity: medium');
    expect(text).toContain('Confidence: high');
    expect(text).toContain('Target: 127.0.0.1');
    expect(text).toContain('Program: acme');
    expect(text).toContain('Scan terjadwal: ya');
    expect(text).toContain('Tool: nmap, nuclei');
    expect(text).toContain('Bukti:\nnmap: 22/tcp open ssh');
    expect(text).toContain('Reproduksi:\nnmap -p 22 127.0.0.1');
    expect(text).toContain('Rekomendasi:\nBatasi akses SSH.');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('Fase 24 — lang=en menyalin dalam bahasa Inggris', () => {
    const text = formatFindingCopy(finding, fullCtx, 'en');
    expect(text).toContain('Finding: Port 22 terbuka');
    expect(text).toContain('Program: acme');
    expect(text).toContain('Scheduled scan: yes');
    expect(text).toContain('Tools: nmap, nuclei');
    expect(text).toContain('Evidence:\nnmap: 22/tcp open ssh');
    expect(text).toContain('Recommendation:\nBatasi akses SSH.');
    expect(text).not.toContain('Temuan:');
    expect(text).not.toContain('Bukti:');
  });

  it('konteks minimal: baris yang tidak ada dihilangkan, bukan ditebak', () => {
    const text = formatFindingCopy(finding, { target: 'example.com', source: 'template-fallback', tools: [] });
    expect(text).toContain('Target: example.com');
    expect(text).not.toContain('Program:');
    expect(text).not.toContain('Dipindai:');
    expect(text).not.toContain('Scan terjadwal');
    expect(text).not.toContain('Tool:');
  });

  it('bagian kosong dihilangkan', () => {
    const text = formatFindingCopy({ ...finding, evidence: '', reproduction: '  ', recommendation: '' }, fullCtx);
    expect(text).not.toContain('Bukti:');
    expect(text).not.toContain('Reproduksi:');
    expect(text).not.toContain('Rekomendasi:');
    expect(text).toContain('Temuan: Port 22 terbuka');
  });
});
