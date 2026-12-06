import { describe, it, expect } from 'vitest';
import {
  validateNucleiArgs,
  buildNucleiArgs,
  parseNucleiJsonl,
  DEFAULT_NUCLEI_TEMPLATES,
} from '../src/tools/nuclei';

const JSONL = [
  JSON.stringify({
    'template-id': 'http/technologies',
    info: { name: 'Tech Detect', severity: 'info', description: 'detected tech' },
    'matched-at': 'http://localhost:8080/',
    host: 'http://localhost:8080',
    type: 'http',
  }),
  JSON.stringify({
    'template-id': 'http/missing-security-headers',
    info: { name: 'Missing Security Headers', severity: 'medium' },
    'matched-at': 'http://localhost:8080/',
    host: 'http://localhost:8080',
  }),
  '[INF] some log line, not JSON',
  'not json at all',
].join('\n');

describe('nuclei args', () => {
  it('accepts a valid URL and applies the default template', () => {
    expect(validateNucleiArgs({ targetUrl: 'http://localhost:8080' })).toEqual({
      targetUrl: 'http://localhost:8080/',
      templates: DEFAULT_NUCLEI_TEMPLATES,
    });
  });

  it('rejects non-http URLs, credentials, bad hosts and path traversal', () => {
    expect(() => validateNucleiArgs({ targetUrl: 'ftp://localhost' })).toThrow(/hanya http/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://user:pass@localhost' })).toThrow(/kredensial/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', templates: '../etc/passwd' })).toThrow(/\.\./);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', templates: 'x; rm -rf /' })).toThrow(/hanya boleh berisi/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', templates: '$(whoami)' })).toThrow(/hanya boleh berisi/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', templates: 'a|b' })).toThrow(/hanya boleh berisi/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', templates: 'a`id`' })).toThrow(/hanya boleh berisi/);
    expect(() => validateNucleiArgs({ targetUrl: 'http://localhost', severity: 'ultra' })).toThrow(/severity tidak dikenal/);
  });

  it('accepts Windows absolute template paths (drive colon, backslash, spaces, parens)', () => {
    expect(
      validateNucleiArgs({
        targetUrl: 'http://localhost:8080',
        templates: 'C:\\Users\\ASUS\\AppData\\Local\\Temp\\bountyswarm-verify-template.yaml',
      }).templates,
    ).toBe('C:\\Users\\ASUS\\AppData\\Local\\Temp\\bountyswarm-verify-template.yaml');
    expect(
      validateNucleiArgs({
        targetUrl: 'http://localhost:8080',
        templates: 'D:\\Dev\\Bug Bounty\\templates\\custom.yaml',
      }).templates,
    ).toBe('D:\\Dev\\Bug Bounty\\templates\\custom.yaml');
    expect(
      validateNucleiArgs({
        targetUrl: 'http://localhost:8080',
        templates: 'C:\\Program Files (x86)\\Nuclei\\templates\\test.yaml',
      }).templates,
    ).toBe('C:\\Program Files (x86)\\Nuclei\\templates\\test.yaml');
  });

  it('builds a fixed allowlist of flags', () => {
    expect(buildNucleiArgs({ targetUrl: 'http://localhost:8080/', templates: 'http/technologies' })).toEqual([
      '-u', 'http://localhost:8080/', '-t', 'http/technologies', '-jsonl', '-silent', '-no-color', '-duc',
    ]);
    expect(
      buildNucleiArgs({ targetUrl: 'http://localhost:8080/', templates: 'http/technologies', severity: 'high,critical' }),
    ).toContain('-severity');
  });
});

describe('nuclei JSONL parsing', () => {
  it('parses findings and skips log lines', () => {
    const findings = parseNucleiJsonl(JSONL);
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ templateId: 'http/technologies', name: 'Tech Detect', severity: 'info' });
    expect(findings[1].severity).toBe('medium');
  });

  it('returns empty for output without matches', () => {
    expect(parseNucleiJsonl('[INF] no results\n')).toEqual([]);
  });
});
