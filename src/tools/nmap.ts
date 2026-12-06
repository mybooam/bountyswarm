/**
 * Nmap — definisi + validasi + parsing (PURE, tanpa child_process).
 * Menjalankannya adalah tugas `electron/mcp/nmap.ts` (main process saja).
 *
 * Argumen yang diizinkan sengaja sempit:
 *  - target: harus lolos `isAllowedTarget` (localhost / privat / hostname)
 *  - ports: daftar/range, total maksimal 2048 port (scan 1-65535 dilarang —
 *    lambat dan di luar kebutuhan bug bounty terarah)
 *  - serviceScan: -sV saja; TIDAK ada flag OS-detection, script, atau
 *    timing agresif — Executor tidak boleh merangkai flag sendiri.
 */
import { isAllowedTarget } from '../security/validate';
import { CodedError } from '../i18n/errors';

export interface OpenPort {
  port: number;
  protocol: 'tcp' | 'udp';
  state: string;
  service: string;
}

export interface NmapArgs {
  target: string;
  ports: string;
  serviceScan: boolean;
}

export const DEFAULT_NMAP_PORTS = '1-1024';
export const MAX_PORT_COUNT = 2048;

export function defaultNmapArgs(target: string): NmapArgs {
  return { target, ports: DEFAULT_NMAP_PORTS, serviceScan: true };
}

const PORTS_RE = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;

export function countPorts(ports: string): number {
  let total = 0;
  for (const part of ports.split(',')) {
    const [a, b] = part.split('-').map(Number);
    total += b === undefined ? 1 : b - a + 1;
  }
  return total;
}

export function validateNmapArgs(input: unknown): NmapArgs {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new CodedError('nmap.argsNotObject');
  }
  const o = input as Record<string, unknown>;
  const target = typeof o.target === 'string' ? o.target.trim().toLowerCase() : '';
  if (!isAllowedTarget(target)) {
    throw new CodedError('nmap.targetNotAllowed', { target: target || '(kosong)' });
  }
  const ports = typeof o.ports === 'string' ? o.ports.trim() : DEFAULT_NMAP_PORTS;
  if (!PORTS_RE.test(ports)) {
    throw new CodedError('nmap.invalidPorts', { ports });
  }
  for (const part of ports.split(',')) {
    for (const n of part.split('-').map(Number)) {
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new CodedError('nmap.portOutOfRange', { ports });
      }
    }
  }
  if (countPorts(ports) > MAX_PORT_COUNT) {
    throw new CodedError('nmap.tooManyPorts', { max: MAX_PORT_COUNT });
  }
  const serviceScan = o.serviceScan === undefined ? true : o.serviceScan === true;
  return { target, ports, serviceScan };
}

/** Flag nmap yang diizinkan — dirakit di sini, TIDAK dari string bebas. */
export function buildNmapArgs(a: NmapArgs): string[] {
  const args = ['-Pn', '-sT', '-T4', '-p', a.ports];
  if (a.serviceScan) args.push('-sV');
  args.push(a.target);
  return args;
}

const PORT_LINE_RE = /^(\d+)\/(tcp|udp)\s+(\S+)\s+(\S+)/;

/** Parse output nmap menjadi daftar port. Baris selain "PORT ..." diabaikan. */
export function parseNmapOutput(text: string): OpenPort[] {
  const out: OpenPort[] = [];
  for (const line of text.split('\n')) {
    const m = PORT_LINE_RE.exec(line.trim());
    if (!m) continue;
    out.push({
      port: Number(m[1]),
      protocol: m[2] as 'tcp' | 'udp',
      state: m[3],
      service: m[4],
    });
  }
  return out;
}
