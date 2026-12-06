/**
 * Runner SQLMap — MAIN PROCESS ONLY. Dijalankan HANYA oleh MCP server,
 * dan MCP server hanya memanggilnya setelah token persetujuan terverifikasi.
 *
 *  - `execFile` TANPA shell — argumen dari allowlist (`buildSqlmapArgs`,
 *    level/risk 1, --batch, tanpa flag destruktif).
 *  - Timeout 300 detik (SQLMap lambat); output-dir per-run di tmp dan
 *    dihapus setelah selesai.
 *  - ENOENT diterjemahkan jadi instruksi pemasangan.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExec, type ExecFn } from './exec';
import {
  buildSqlmapArgs,
  parseSqlmapOutput,
  validateSqlmapArgs,
  type SqlmapArgs,
  type SqlmapResultData,
} from '../../src/tools/sqlmap';
import { CodedError, type ErrorCode, type ErrorParams } from '../../src/i18n/errors';

export class SqlmapError extends CodedError {
  constructor(code: ErrorCode, params?: ErrorParams) {
    super(code, params);
    this.name = 'SqlmapError';
  }
}

export interface SqlmapResult {
  tool: 'run_sqlmap';
  target: string;
  vulnerable: boolean;
  findings: SqlmapResultData['findings'];
  rawOutput: string;
  durationMs: number;
}

export function resolveSqlmapBinary(): string {
  return process.env.SQLMAP_BINARY?.trim() || 'sqlmap';
}

const defaultExec: ExecFn = createExec({
  notFound: () => new SqlmapError('tool.sqlmapNotInstalled'),
  timedOut: () => new SqlmapError('tool.sqlmapTimeout'),
  failed: (detail) => new SqlmapError('tool.sqlmapFailed', { detail }),
});

export async function runSqlmap(input: unknown, execFn: ExecFn = defaultExec): Promise<SqlmapResult> {
  const args: SqlmapArgs = validateSqlmapArgs(input);
  const started = Date.now();
  const outputDir = mkdtempSync(join(tmpdir(), 'bountyswarm-sqlmap-'));
  try {
    const { stdout } = await execFn(resolveSqlmapBinary(), buildSqlmapArgs(args, outputDir), { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseSqlmapOutput(stdout);
    return {
      tool: 'run_sqlmap',
      target: args.targetUrl,
      vulnerable: parsed.vulnerable,
      findings: parsed.findings,
      rawOutput: stdout.slice(0, 8000),
      durationMs: Date.now() - started,
    };
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}
