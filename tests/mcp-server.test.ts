import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createMcpServer } from '../electron/mcp/server';
import { ApprovalStore } from '../electron/mcp/approvals';

const BEARER = 'test-bearer-token';
const ARGS = { target: 'localhost', ports: '1-1024', serviceScan: true };

async function rpc(url: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('MCP server — auth + approval gate', () => {
  const store = new ApprovalStore();
  let url = '';
  let stop: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    const mcp = createMcpServer({
      bearerToken: BEARER,
      approvalStore: store,
      runTool: async (name) => {
        if (name === 'run_nuclei') {
          return {
            tool: 'run_nuclei',
            target: 'http://localhost:8080',
            findings: [{ templateId: 'http/technologies', name: 'Tech', severity: 'info', matchedAt: 'http://localhost:8080/', host: 'http://localhost:8080' }],
            rawOutput: 'fake nuclei jsonl',
            durationMs: 5,
          };
        }
        if (name === 'run_sqlmap') {
          return {
            tool: 'run_sqlmap',
            target: 'http://localhost:8080/cari?q=1',
            vulnerable: false,
            findings: [],
            rawOutput: 'fake sqlmap output',
            durationMs: 5,
          };
        }
        return {
          tool: 'run_nmap',
          target: 'localhost',
          openPorts: [{ port: 22, protocol: 'tcp', state: 'open', service: 'ssh' }],
          rawOutput: 'fake nmap output',
          durationMs: 5,
        };
      },
    });
    const started = await mcp.start();
    url = started.url;
    stop = mcp.stop;
  });

  afterAll(async () => {
    await stop();
  });

  it('rejects requests without a Bearer token (401)', async () => {
    const { status } = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(status).toBe(401);
  });

  it('rejects a wrong Bearer token (401)', async () => {
    const { status } = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, 'salah');
    expect(status).toBe(401);
  });

  it('answers initialize + tools/list with all three tools', async () => {
    const init = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, BEARER);
    expect(init.status).toBe(200);
    expect((init.json.result as Record<string, unknown>).serverInfo).toBeDefined();
    const list = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, BEARER);
    const tools = (list.json.result as { tools: { name: string }[] }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(['run_nmap', 'run_nuclei', 'run_sqlmap']);
  });

  it('refuses tools/call without an approvalToken — tool never runs', async () => {
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'run_nmap', arguments: { target: 'localhost' } } },
      BEARER,
    );
    expect((res.json.error as { code: number }).code).toBe(-32602);
  });

  it('runs the tool with a valid single-use approval token', async () => {
    const token = store.issue('run_nmap', 'localhost', ARGS);
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run_nmap', arguments: { ...ARGS, approvalToken: token } } },
      BEARER,
    );
    const content = (res.json.result as { content: { text: string }[] }).content;
    const result = JSON.parse(content[0].text) as { openPorts: unknown[] };
    expect(result.openPorts).toHaveLength(1);
  });

  it('refuses the same approval token a second time', async () => {
    const token = store.issue('run_nmap', 'localhost', ARGS);
    const call = () =>
      rpc(
        url,
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_nmap', arguments: { ...ARGS, approvalToken: token } } },
        BEARER,
      );
    const first = await call();
    expect(first.json.error).toBeUndefined();
    const second = await call();
    expect((second.json.error as { code: number }).code).toBe(-32602);
  });

  it('runs run_nuclei with a valid approval token', async () => {
    const args = { targetUrl: 'http://localhost:8080/', templates: 'http/technologies' };
    const token = store.issue('run_nuclei', 'http://localhost:8080/', args);
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'run_nuclei', arguments: { ...args, approvalToken: token } } },
      BEARER,
    );
    const content = (res.json.result as { content: { text: string }[] }).content;
    const result = JSON.parse(content[0].text) as { findings: unknown[] };
    expect(result.findings).toHaveLength(1);
  });

  it('runs run_sqlmap with a valid approval token', async () => {
    const args = { targetUrl: 'http://localhost:8080/cari?q=1' };
    const token = store.issue('run_sqlmap', 'http://localhost:8080/cari?q=1', args);
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'run_sqlmap', arguments: { ...args, approvalToken: token } } },
      BEARER,
    );
    const content = (res.json.result as { content: { text: string }[] }).content;
    const result = JSON.parse(content[0].text) as { vulnerable: boolean };
    expect(result.vulnerable).toBe(false);
  });

  it('refuses run_nuclei when the approval was issued for a non-normalized URL', async () => {
    // Regresi: token harus terikat pada URL yang dinormalisasi validator
    // ('http://localhost:8080/' dengan slash) — token yang diterbitkan
    // untuk bentuk mentah ('http://localhost:8080') tidak boleh lolos.
    const token = store.issue('run_nuclei', 'http://localhost:8080', { targetUrl: 'http://localhost:8080', templates: 'http/technologies' });
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'run_nuclei', arguments: { targetUrl: 'http://localhost:8080', templates: 'http/technologies', approvalToken: token } } },
      BEARER,
    );
    expect((res.json.error as { code: number }).code).toBe(-32602);
    expect((res.json.error as { message: string }).message).toMatch(/approvalToken tidak valid/);
  });

  it('refuses run_sqlmap without a GET parameter in the URL', async () => {
    const res = await rpc(
      url,
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'run_sqlmap', arguments: { targetUrl: 'http://localhost:8080/cari', approvalToken: 'tok' } } },
      BEARER,
    );
    expect((res.json.error as { code: number }).code).toBe(-32602);
    expect((res.json.error as { message: string }).message).toMatch(/parameter GET/);
  });

  it('returns -32601 for unknown methods', async () => {
    const res = await rpc(url, { jsonrpc: '2.0', id: 6, method: 'tools/evil', params: {} }, BEARER);
    expect((res.json.error as { code: number }).code).toBe(-32601);
  });
});
