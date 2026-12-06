/**
 * MCP Server lokal — JSON-RPC 2.0 di atas HTTP (subset MCP yang cukup
 * untuk tools: `initialize`, `tools/list`, `tools/call`).
 *
 * Bukan library `electron-mcp-bridge` (paket itu tidak diverifikasi
 * keberadaannya — kami tidak mengarang dependensi): server ini ditulis
 * langsung di atas `node:http`, dan perilakunya diuji unit.
 * Executor berbicara ke server ini lewat protokol MCP, bukan lewat
 * pemanggilan fungsi langsung — batas itu yang diuji di Fase 3.
 *
 * Tools (Fase 5): run_nmap, run_nuclei, run_sqlmap. Semuanya memakai
 * pola yang sama: validasi argumen -> verifikasi approvalToken sekali
 * pakai (terikat tool+target+args) -> jalankan runner.
 *
 * Keamanan:
 *  - Bind HANYA 127.0.0.1, port ephemeral (0) — tidak pernah 0.0.0.0.
 *  - Setiap request wajib `Authorization: Bearer <token>` (token acak
 *    per-launch dari main.ts, hanya di memori). Tanpa itu: HTTP 401.
 *  - `tools/call` wajib menyertakan `approvalToken` sekali pakai —
 *    diverifikasi SEBELUM tool jalan. Tanpa itu / token bekas / tidak
 *    cocok: JSON-RPC -32602, tool TIDAK jalan.
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { ApprovalStore } from './approvals';
import { runNmap, type NmapResult } from './nmap';
import { runNuclei, type NucleiResult } from './nuclei';
import { runSqlmap, type SqlmapResult } from './sqlmap';
import { validateNmapArgs } from '../../src/tools/nmap';
import { validateNucleiArgs } from '../../src/tools/nuclei';
import { validateSqlmapArgs } from '../../src/tools/sqlmap';
import { CodedError } from '../../src/i18n/errors';

type ToolResult = NmapResult | NucleiResult | SqlmapResult;

export interface McpServerOptions {
  bearerToken: string;
  approvalStore: ApprovalStore;
  /** Di-inject di test supaya tidak menjalankan tool sungguhan. */
  runTool?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface ToolDef {
  description: string;
  inputSchema: Record<string, unknown>;
  /** Validasi argumen mentah -> argumen terikat (yang dipakai approval + runner). */
  validate: (args: Record<string, unknown>) => Record<string, unknown>;
  /** Target untuk binding approval (host/URL). */
  targetOf: (boundArgs: Record<string, unknown>) => string;
  run: (boundArgs: Record<string, unknown>) => Promise<ToolResult>;
}

const MCP_PROTOCOL_VERSION = '2024-11-05';
const MAX_BODY_BYTES = 1024 * 1024;

const TOOLS: Record<string, ToolDef> = {
  run_nmap: {
    description: 'Pindai port TCP target dengan nmap (connect scan). Hanya jalan setelah persetujuan Bos (approvalToken wajib).',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Hostname atau localhost' },
        ports: { type: 'string', description: 'Contoh: 80,443 atau 1-1024 (default 1-1024, maks 2048 port)' },
        serviceScan: { type: 'boolean', description: 'Aktifkan -sV (default true)' },
        approvalToken: { type: 'string', description: 'Token persetujuan sekali pakai dari main process' },
      },
      required: ['target', 'approvalToken'],
    },
    validate: (args) => {
      const a = validateNmapArgs(args);
      return { target: a.target, ports: a.ports, serviceScan: a.serviceScan };
    },
    targetOf: (b) => String(b.target),
    run: (b) => runNmap(b),
  },
  run_nuclei: {
    description: 'Pindai kerentanan web dengan Nuclei (template YAML). Hanya jalan setelah persetujuan Bos (approvalToken wajib).',
    inputSchema: {
      type: 'object',
      properties: {
        targetUrl: { type: 'string', description: 'URL http(s) target, contoh: http://localhost:8080' },
        templates: { type: 'string', description: 'Template Nuclei, contoh: http/technologies atau path .yaml absolut (default http/technologies)' },
        severity: { type: 'string', description: 'Filter severity: critical,high,medium,low,info (opsional)' },
        approvalToken: { type: 'string', description: 'Token persetujuan sekali pakai dari main process' },
      },
      required: ['targetUrl', 'approvalToken'],
    },
    validate: (args) => {
      const a = validateNucleiArgs(args);
      return { targetUrl: a.targetUrl, templates: a.templates, ...(a.severity ? { severity: a.severity } : {}) };
    },
    targetOf: (b) => String(b.targetUrl),
    run: (b) => runNuclei(b),
  },
  run_sqlmap: {
    description: 'Uji SQL injection parameter GET dengan sqlmap (level/risk 1, --batch). Hanya jalan setelah persetujuan Bos (approvalToken wajib).',
    inputSchema: {
      type: 'object',
      properties: {
        targetUrl: { type: 'string', description: 'URL http(s) dengan parameter GET, contoh: http://localhost:8080/cari?q=1' },
        approvalToken: { type: 'string', description: 'Token persetujuan sekali pakai dari main process' },
      },
      required: ['targetUrl', 'approvalToken'],
    },
    validate: (args) => {
      const a = validateSqlmapArgs(args);
      return { targetUrl: a.targetUrl };
    },
    targetOf: (b) => String(b.targetUrl),
    run: (b) => runSqlmap(b),
  },
};

function isAuthorized(req: IncomingMessage, bearerToken: string): boolean {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(bearerToken);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function createMcpServer(opts: McpServerOptions): {
  start: () => Promise<{ port: number; url: string }>;
  stop: () => Promise<void>;
} {
  let server: Server | null = null;

  const runTool = opts.runTool ?? (async (name: string, args: Record<string, unknown>) => TOOLS[name].run(args));

  async function handleRpc(req: JsonRpcRequest): Promise<Record<string, unknown>> {
    const id = req.id ?? null;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
    const err = (code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return err(-32600, 'Invalid Request: butuh jsonrpc 2.0 + method.');
    }
    switch (req.method) {
      case 'initialize':
        return ok({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'bountyswarm-mcp', version: '0.5.0' },
        });
      case 'tools/list':
        return ok({
          tools: Object.entries(TOOLS).map(([name, def]) => ({
            name,
            description: def.description,
            inputSchema: def.inputSchema,
          })),
        });
      case 'tools/call': {
        const params = req.params ?? {};
        const toolName = String(params.name ?? '');
        const def = TOOLS[toolName];
        if (!def) return err(-32602, `Tool tidak dikenal: ${toolName}.`);
        const rawArgs = (params.arguments ?? {}) as Record<string, unknown>;
        const approvalToken = rawArgs.approvalToken;
        if (typeof approvalToken !== 'string' || !approvalToken) {
          return err(-32602, `tools/call ${toolName} wajib menyertakan approvalToken.`);
        }
        let boundArgs: Record<string, unknown>;
        try {
          const { approvalToken: _dropped, ...toolArgs } = rawArgs;
          boundArgs = def.validate(toolArgs);
        } catch (e) {
          if (e instanceof CodedError) return err(-32602, e.message, { errorCode: e.code, params: e.params });
          return err(-32602, e instanceof Error ? e.message : 'Argumen tidak valid.');
        }
        if (!opts.approvalStore.verify(approvalToken, toolName, def.targetOf(boundArgs), boundArgs)) {
          return err(-32602, 'approvalToken tidak valid, sudah dipakai, kedaluwarsa, atau tidak cocok dengan tool/target/args ini. Tool TIDAK dijalankan.');
        }
        try {
          const result = await runTool(toolName, boundArgs);
          return ok({ content: [{ type: 'text', text: JSON.stringify(result) }] });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: JSON.stringify(e instanceof CodedError ? { error: e.message, code: e.code, params: e.params } : { error: e instanceof Error ? e.message : 'Tool gagal.' }) }], isError: true });
        }
      }
      default:
        return err(-32601, `Method tidak dikenal: ${req.method}.`);
    }
  }

  async function start(): Promise<{ port: number; url: string }> {
    server = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/mcp') {
        sendJson(res, 404, { error: 'Not found. MCP endpoint: POST /mcp.' });
        return;
      }
      if (!isAuthorized(req, opts.bearerToken)) {
        sendJson(res, 401, { error: 'Unauthorized: Bearer token wajib.' });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        void (async () => {
          let body: unknown;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          } catch {
            sendJson(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: body bukan JSON.' } });
            return;
          }
          sendJson(res, 200, await handleRpc(body as JsonRpcRequest));
        })();
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('MCP server gagal bind ke 127.0.0.1.');
    return { port: address.port, url: `http://127.0.0.1:${address.port}/mcp` };
  }

  async function stop(): Promise<void> {
    if (!server) return;
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
  }

  return { start, stop };
}
