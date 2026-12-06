import { describe, it, expect } from 'vitest';
import {
  validateSqlmapArgs,
  buildSqlmapArgs,
  parseSqlmapOutput,
  sqlmapNotInjectable,
} from '../src/tools/sqlmap';

const VULNERABLE = `
[12:00:00] [INFO] testing 'AND boolean-based blind - WHERE or HAVING clause'
[12:00:01] [INFO] testing 'MySQL UNION query (NULL) - 1 to 10 columns'
Parameter: q (GET)
    Type: boolean-based blind
    Title: AND boolean-based blind - WHERE or HAVING clause
    Payload: q=1 AND 1234=1234
[12:00:02] [INFO] the back-end DBMS is MySQL
`;

const CLEAN = `
[12:00:00] [INFO] testing connection to the target URL
[12:00:05] [WARNING] all tested parameters do not appear to be injectable
`;

describe('sqlmap args', () => {
  it('accepts a URL with a GET parameter', () => {
    expect(validateSqlmapArgs({ targetUrl: 'http://localhost:8080/cari?q=1' })).toEqual({
      targetUrl: 'http://localhost:8080/cari?q=1',
    });
  });

  it('rejects URLs without a parameter, non-http, or bad hosts', () => {
    expect(() => validateSqlmapArgs({ targetUrl: 'http://localhost:8080/cari' })).toThrow(/parameter GET/);
    expect(() => validateSqlmapArgs({ targetUrl: 'ftp://localhost:8080/?q=1' })).toThrow(/hanya http/);
    expect(() => validateSqlmapArgs({ targetUrl: 'not a url' })).toThrow(/bukan URL yang valid/);
  });

  it('builds a locked-down flag set (level/risk 1, batch, no dump/shell)', () => {
    const args = buildSqlmapArgs({ targetUrl: 'http://localhost:8080/cari?q=1' }, '/tmp/out');
    expect(args).toContain('--batch');
    expect(args).toContain('--level=1');
    expect(args).toContain('--risk=1');
    expect(args.join(' ')).not.toMatch(/--dump|--os-shell|--sql-shell/);
  });
});

describe('sqlmap output parsing', () => {
  it('parses a vulnerable parameter block', () => {
    const res = parseSqlmapOutput(VULNERABLE);
    expect(res.vulnerable).toBe(true);
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]).toEqual({
      parameter: 'q (GET)',
      type: 'boolean-based blind',
      title: 'AND boolean-based blind - WHERE or HAVING clause',
    });
  });

  it('reports not vulnerable when nothing is injectable', () => {
    const res = parseSqlmapOutput(CLEAN);
    expect(res.vulnerable).toBe(false);
    expect(res.findings).toEqual([]);
    expect(sqlmapNotInjectable(CLEAN)).toBe(true);
  });
});
