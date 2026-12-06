import { describe, it, expect, vi } from 'vitest';
import { runExecutorStep } from '../src/agents/crew';
import type { PlanStep } from '../electron/preload';

const approve = async () => ({ approved: true, approvalToken: 'tok-1' });

describe('Executor — nuclei & sqlmap (Fase 5)', () => {
  it('runs nuclei with the URL target and returns its findings', async () => {
    const step: PlanStep = { id: 's2', title: 'Template scan', tool: 'nuclei', target: 'http://localhost:8080', requiresApproval: true };
    const callTool = vi.fn().mockResolvedValue({
      ok: true,
      nucleiFindings: [{ templateId: 'http/technologies', name: 'Tech', severity: 'info', matchedAt: 'http://localhost:8080/', host: 'http://localhost:8080' }],
      rawOutput: '{}',
    });
    const res = await runExecutorStep(step, { requestApproval: approve, callTool });
    expect(res.status).toBe('done');
    expect(res.nucleiFindings).toHaveLength(1);
    expect(callTool).toHaveBeenCalledWith(
      'run_nuclei',
      expect.objectContaining({ targetUrl: 'http://localhost:8080/', templates: 'http/technologies' }),
      'tok-1',
    );
  });

  it('runs sqlmap with the URL target and returns vulnerable=false', async () => {
    const step: PlanStep = { id: 's3', title: 'Uji SQLi', tool: 'sqlmap', target: 'http://localhost:8080/cari?q=1', requiresApproval: true };
    const callTool = vi.fn().mockResolvedValue({ ok: true, sqlmapResult: { vulnerable: false, findings: [] }, rawOutput: 'clean' });
    const res = await runExecutorStep(step, { requestApproval: approve, callTool });
    expect(res.status).toBe('done');
    expect(res.sqlmapResult?.vulnerable).toBe(false);
    expect(callTool).toHaveBeenCalledWith('run_sqlmap', { targetUrl: 'http://localhost:8080/cari?q=1' }, 'tok-1');
  });

  it('does NOT call nuclei when the Boss denies', async () => {
    const callTool = vi.fn();
    const res = await runExecutorStep(
      { id: 's2', title: 'Template scan', tool: 'nuclei', target: 'http://localhost:8080', requiresApproval: true },
      { requestApproval: async () => ({ approved: false }), callTool },
    );
    expect(res.status).toBe('denied');
    expect(callTool).not.toHaveBeenCalled();
  });

  it('fails a sqlmap step whose URL has no GET parameter', async () => {
    const res = await runExecutorStep(
      { id: 's3', title: 'Uji SQLi', tool: 'sqlmap', target: 'http://localhost:8080/cari', requiresApproval: true },
      { requestApproval: vi.fn(), callTool: vi.fn() },
    );
    expect(res.status).toBe('failed');
    expect(res.error).toMatch(/parameter GET/);
  });
});
