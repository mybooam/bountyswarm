import { describe, it, expect, vi } from 'vitest';
import { runExecutorStep } from '../src/agents/crew';
import type { NmapArgs } from '../src/tools/nmap';
import type { PlanStep } from '../electron/preload';

const NMAP_STEP: PlanStep = { id: 's1', title: 'Port scan localhost', tool: 'nmap', target: 'localhost', requiresApproval: true };
const MANUAL_STEP: PlanStep = { id: 's9', title: 'Verify + report', tool: 'manual', target: 'localhost', requiresApproval: false };

describe('Executor — approval first, tool second', () => {
  it('does NOT call the tool when the Boss denies', async () => {
    const callTool = vi.fn();
    const res = await runExecutorStep(NMAP_STEP, {
      requestApproval: async () => ({ approved: false }),
      callTool,
    });
    expect(res.status).toBe('denied');
    expect(callTool).not.toHaveBeenCalled();
  });

  it('calls run_nmap via MCP with the approval token when approved', async () => {
    const callTool = vi.fn().mockResolvedValue({ ok: true, openPorts: [{ port: 22, protocol: 'tcp', state: 'open', service: 'ssh' }], rawOutput: 'ok' });
    const res = await runExecutorStep(NMAP_STEP, {
      requestApproval: async (_step, args) => {
        const a = args as NmapArgs;
        expect(a.target).toBe('localhost');
        expect(a.ports).toBe('1-1024');
        return { approved: true, approvalToken: 'tok-123' };
      },
      callTool,
    });
    expect(res.status).toBe('done');
    expect(res.openPorts).toHaveLength(1);
    expect(callTool).toHaveBeenCalledWith('run_nmap', { target: 'localhost', ports: '1-1024', serviceScan: true }, 'tok-123');
  });

  it('reports failed when the tool call throws', async () => {
    const res = await runExecutorStep(NMAP_STEP, {
      requestApproval: async () => ({ approved: true, approvalToken: 'tok-123' }),
      callTool: async () => {
        throw new Error('MCP server tidak terjangkau');
      },
    });
    expect(res.status).toBe('failed');
    expect(res.error).toMatch(/tidak terjangkau/);
  });

  it('skips manual steps without asking for approval', async () => {
    const requestApproval = vi.fn();
    const res = await runExecutorStep(MANUAL_STEP, { requestApproval, callTool: vi.fn() });
    expect(res.status).toBe('skipped');
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('fails clearly for a nuclei step with an invalid URL target', async () => {
    const res = await runExecutorStep(
      { id: 's2', title: 'Template scan', tool: 'nuclei', target: 'bukan-url', requiresApproval: true },
      { requestApproval: vi.fn(), callTool: vi.fn() },
    );
    expect(res.status).toBe('failed');
    expect(res.error).toMatch(/bukan URL yang valid/);
  });
});
