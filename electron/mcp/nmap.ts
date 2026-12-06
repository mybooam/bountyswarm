/**
 * Runner Nmap — MAIN PROCESS ONLY. Dijalankan HANYA oleh MCP server,
 * dan MCP server hanya memanggilnya setelah token persetujuan terverifikasi.
 *
 *  - `execFile` TANPA shell — argumen dirakit dari allowlist
 *    (`buildNmapArgs`), tidak pernah dari string perintah bebas.
 *  - `-sT` (connect scan): tidak butuh raw socket, jadi berjalan di
 *    sandbox / mesin tanpa CAP_NET_RAW. `-Pn` melewati host discovery.
 *  - Timeout 120 detik, output dibatasi, error nmap yang hilang
 *    (ENOENT) diterjemahkan jadi instruksi pemasangan.
 */
import { createExec, type ExecFn } from './exec';
import {
  buildNmapArgs,
  parseNmapOutput,
  validateNmapArgs,
  type NmapArgs,
  type OpenPort,
} from '../../src/tools/nmap';
import { CodedError, type ErrorCode, type ErrorParams } from '../../src/i18n/errors';

export class NmapError extends CodedError {
  constructor(code: ErrorCode, params?: ErrorParams) {
    super(code, params);
    this.name = 'NmapError';
  }
}

export interface NmapResult {
  tool: 'run_nmap';
  target: string;
  openPorts: OpenPort[];
  /** Output mentah, dipotong — cukup untuk diagnosis, tanpa membanjiri UI. */
  rawOutput: string;
  durationMs: number;
}

export function resolveNmapBinary(): string {
  return process.env.NMAP_BINARY?.trim() || 'nmap';
}

const defaultExec: ExecFn = createExec({
  notFound: () => new NmapError('tool.nmapNotInstalled'),
  timedOut: () => new NmapError('tool.nmapTimeout'),
  failed: (detail) => new NmapError('tool.nmapFailed', { detail }),
});

export async function runNmap(input: unknown, execFn: ExecFn = defaultExec): Promise<NmapResult> {
  const args: NmapArgs = validateNmapArgs(input);
  const started = Date.now();
  const { stdout } = await execFn(resolveNmapBinary(), buildNmapArgs(args), { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  const ports = parseNmapOutput(stdout);
  return {
    tool: 'run_nmap',
    target: args.target,
    openPorts: ports.filter((p) => p.state === 'open'),
    rawOutput: stdout.slice(0, 8000),
    durationMs: Date.now() - started,
  };
}
