/**
 * MCP Client — dipakai main process untuk berbicara ke MCP server lokal
 * lewat HTTP + JSON-RPC (bukan pemanggilan fungsi langsung).
 */
import { randomUUID } from 'node:crypto';
import { CodedError, type ErrorCode, type ErrorParams } from '../../src/i18n/errors';

export class McpClientError extends CodedError {
  constructor(code: ErrorCode, params?: ErrorParams) {
    super(code, params);
    this.name = 'McpClientError';
  }
}

export async function callMcpTool(
  baseUrl: string,
  bearerToken: string,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } }),
    });
  } catch (err) {
    throw new McpClientError('mcp.unreachable', { detail: err instanceof Error ? err.message : 'unknown' });
  }
  if (res.status === 401) throw new McpClientError('mcp.unauthorized');
  const data = (await res.json()) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  if (data.error) {
    const inner = (data.error as { data?: { errorCode?: string; params?: ErrorParams } }).data;
    if (inner?.errorCode) throw new CodedError(inner.errorCode as ErrorCode, inner.params);
    throw new McpClientError('mcp.error', { detail: data.error.message ?? 'unknown' });
  }
  const text = data.result?.content?.[0]?.text;
  if (typeof text !== 'string') throw new McpClientError('mcp.noContent');
  try {
    return JSON.parse(text);
  } catch {
    throw new McpClientError('mcp.nonJson');
  }
}

export async function listMcpTools(baseUrl: string, bearerToken: string): Promise<string[]> {
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearerToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/list', params: {} }),
  });
  if (!res.ok) throw new McpClientError('mcp.listFailed', { status: res.status });
  const data = (await res.json()) as { result?: { tools?: { name?: string }[] } };
  return (data.result?.tools ?? []).map((t) => t.name ?? '').filter(Boolean);
}
