import { describe, it, expect } from 'vitest';
import {
  validateNmapArgs,
  buildNmapArgs,
  parseNmapOutput,
  countPorts,
  DEFAULT_NMAP_PORTS,
} from '../src/tools/nmap';

const SAMPLE = `Starting Nmap 7.94SVN ( https://nmap.org ) at 2026-12-06 00:38 +07
Nmap scan report for localhost (127.0.0.1)
Host is up (0.000091s latency).

PORT      STATE SERVICE
22/tcp    open  ssh
80/tcp    open  http
443/tcp   closed https
8080/tcp  filtered http-proxy

Nmap done: 1 IP address (1 host up) scanned in 0.05 seconds`;

describe('nmap args', () => {
  it('accepts valid args and applies defaults', () => {
    expect(validateNmapArgs({ target: 'localhost' })).toEqual({
      target: 'localhost',
      ports: DEFAULT_NMAP_PORTS,
      serviceScan: true,
    });
  });

  it('rejects disallowed targets and bad ports', () => {
    expect(() => validateNmapArgs({ target: '' })).toThrow(/Target tidak diizinkan/);
    expect(() => validateNmapArgs({ target: 'localhost', ports: 'abc' })).toThrow(/Format ports/);
    expect(() => validateNmapArgs({ target: 'localhost', ports: '0' })).toThrow(/1–65535/);
    expect(() => validateNmapArgs({ target: 'localhost', ports: '70000' })).toThrow(/1–65535/);
    expect(() => validateNmapArgs({ target: 'localhost', ports: '1-65535' })).toThrow(/Terlalu banyak port/);
  });

  it('counts ports across ranges', () => {
    expect(countPorts('80,443')).toBe(2);
    expect(countPorts('1-1024')).toBe(1024);
  });

  it('builds a fixed allowlist of flags (no free-form options)', () => {
    expect(buildNmapArgs({ target: 'localhost', ports: '80,443', serviceScan: true })).toEqual([
      '-Pn', '-sT', '-T4', '-p', '80,443', '-sV', 'localhost',
    ]);
    expect(buildNmapArgs({ target: 'localhost', ports: '22', serviceScan: false })).not.toContain('-sV');
  });
});

describe('nmap output parsing', () => {
  it('parses open/closed/filtered ports', () => {
    const ports = parseNmapOutput(SAMPLE);
    expect(ports).toHaveLength(4);
    expect(ports[0]).toEqual({ port: 22, protocol: 'tcp', state: 'open', service: 'ssh' });
    expect(ports[2].state).toBe('closed');
  });

  it('returns empty for a host with no port lines', () => {
    expect(parseNmapOutput('All 1024 scanned ports are closed.\n')).toEqual([]);
  });
});
