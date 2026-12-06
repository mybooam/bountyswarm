import { describe, it, expect } from 'vitest';
import {
  checkScope,
  domainMatches,
  hostOfTarget,
  isLocalHost,
  isTargetInScope,
  matchScope,
  validateScopeFile,
  type ProgramScope,
} from '../src/scope/scope';

const PROGRAMS: ProgramScope[] = [
  { handle: 'contoh-program', domains: ['example.com', '*.example.com'], tools: ['nmap', 'nuclei'] },
  { handle: 'api-saja', domains: ['api.lain.dev'], tools: ['sqlmap'] },
];

describe('domainMatches', () => {
  it('exact match dan case-insensitive', () => {
    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('Example.COM', 'example.com')).toBe(true);
    expect(domainMatches('example.com', 'sub.example.com')).toBe(false);
  });

  it('wildcard mencakup subdomain, bukan apex', () => {
    expect(domainMatches('*.example.com', 'sub.example.com')).toBe(true);
    expect(domainMatches('*.example.com', 'a.b.example.com')).toBe(true);
    expect(domainMatches('*.example.com', 'example.com')).toBe(false);
    expect(domainMatches('*.example.com', 'example.com.evil.com')).toBe(false);
  });
});

describe('isLocalHost', () => {
  it('localhost, loopback, privat', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('10.0.0.5')).toBe(true);
    expect(isLocalHost('192.168.1.1')).toBe(true);
    expect(isLocalHost('172.16.0.1')).toBe(true);
    expect(isLocalHost('172.31.255.255')).toBe(true);
    expect(isLocalHost('::1')).toBe(true);
  });

  it('bukan privat: 172.15, 172.32, 172.2.x, publik', () => {
    expect(isLocalHost('172.15.0.1')).toBe(false);
    expect(isLocalHost('172.32.0.1')).toBe(false);
    expect(isLocalHost('172.2.3.4')).toBe(false);
    expect(isLocalHost('8.8.8.8')).toBe(false);
    expect(isLocalHost('example.com')).toBe(false);
  });
});

describe('checkScope / matchScope', () => {
  it('domain publik tanpa program → denied', () => {
    expect(checkScope([], 'example.com', 'nmap').allowed).toBe(false);
    expect(checkScope(PROGRAMS, 'evil.com', 'nmap').allowed).toBe(false);
  });

  it('program cocok → program handle dikembalikan', () => {
    const c = checkScope(PROGRAMS, 'sub.example.com', 'nuclei');
    expect(c.allowed).toBe(true);
    expect(c.kind).toBe('program');
    if (c.kind === 'program') expect(c.program.handle).toBe('contoh-program');
    expect(matchScope(PROGRAMS, 'api.lain.dev', 'nmap')).toBeNull(); // program ini hanya sqlmap
    expect(matchScope(PROGRAMS, 'api.lain.dev', 'sqlmap')?.handle).toBe('api-saja');
  });

  it('localhost selalu local tanpa program', () => {
    expect(checkScope([], '127.0.0.1', 'sqlmap')).toEqual({ allowed: true, kind: 'local' });
  });
});

describe('validateScopeFile', () => {
  it('menerima file valid dan menormalisasi', () => {
    const out = validateScopeFile({
      programs: [{ handle: ' Contoh-Program ', domains: ['EXAMPLE.com', 'example.com'], tools: ['nmap', 'nmap'] }],
    });
    expect(out.programs[0].handle).toBe('contoh-program');
    expect(out.programs[0].domains).toEqual(['example.com']);
    expect(out.programs[0].tools).toEqual(['nmap']);
  });

  it('menolak handle buruk, duplikat, domain buruk, tools kosong', () => {
    expect(() => validateScopeFile({ programs: [{ handle: 'A B', domains: ['x.com'], tools: ['nmap'] }] })).toThrow(/handle/);
    expect(() => validateScopeFile({ programs: [{ handle: 'a', domains: ['x.com'], tools: ['nmap'] }] })).toThrow(/handle/);
    expect(() =>
      validateScopeFile({
        programs: [
          { handle: 'dup', domains: ['x.com'], tools: ['nmap'] },
          { handle: 'dup', domains: ['y.com'], tools: ['nmap'] },
        ],
      }),
    ).toThrow(/duplikat/);
    expect(() => validateScopeFile({ programs: [{ handle: 'ok', domains: ['not a domain'], tools: ['nmap'] }] })).toThrow(/domain/);
    expect(() => validateScopeFile({ programs: [{ handle: 'ok', domains: ['x.com'], tools: [] }] })).toThrow(/tools/);
    expect(() => validateScopeFile({ programs: [{ handle: 'ok', domains: ['x.com'], tools: ['burp'] }] })).toThrow(/tool tidak dikenal/);
    expect(() => validateScopeFile({ programs: 'bukan-array' })).toThrow(/array/);
  });
});

describe('hostOfTarget / isTargetInScope', () => {
  it('host dari URL vs host mentah', () => {
    expect(hostOfTarget('http://sub.example.com/search?q=test')).toBe('sub.example.com');
    expect(hostOfTarget('127.0.0.1')).toBe('127.0.0.1');
  });

  it('host publik yang tidak diizinkan validate → denied', () => {
    expect(isTargetInScope(PROGRAMS, 'http://169.254.169.254/', 'nmap').allowed).toBe(false);
    expect(isTargetInScope(PROGRAMS, 'http://sub.example.com/', 'nuclei').allowed).toBe(true);
    expect(isTargetInScope(PROGRAMS, 'http://127.0.0.1:8080/', 'sqlmap').allowed).toBe(true);
  });
});
