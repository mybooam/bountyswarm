import { describe, it, expect } from 'vitest';
import {
  auditLogFilename,
  auditLogInfo,
  auditLogToCsv,
  auditLogToFormat,
  auditLogToJsonl,
} from '../src/security/auditExport';
import type { AuditLine } from '../src/backup/backup';

const lines: AuditLine[] = [
  { ts: '2026-12-06T00:00:00.000Z', event: 'app.start', detail: { version: '0.1.0' } },
  { ts: '2026-12-06T00:01:00.000Z', event: 'tool.run', detail: { tool: 'run_nmap', target: '127.0.0.1', note: 'a,b "c"' } },
];

describe('auditLogToJsonl', () => {
  it('satu baris JSON per kejadian, bisa diparse kembali', () => {
    const out = auditLogToJsonl(lines);
    const back = out.trim().split('\n').map((l) => JSON.parse(l) as AuditLine);
    expect(back).toHaveLength(2);
    expect(back[1].event).toBe('tool.run');
    expect(back[1].detail).toEqual({ tool: 'run_nmap', target: '127.0.0.1', note: 'a,b "c"' });
  });

  it('log kosong → string kosong', () => {
    expect(auditLogToJsonl([])).toBe('');
  });
});

describe('auditLogToCsv', () => {
  it('header + baris, detail JSON bisa dibaca kembali (roundtrip CSV)', () => {
    const out = auditLogToCsv(lines);
    const rows = out.trim().split('\n');
    expect(rows[0]).toBe('ts,event,detail');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain('app.start');
    expect(rows[2]).toContain('tool.run');
    expect(rows[2].startsWith('2026-12-06T00:01:00.000Z,tool.run,')).toBe(true);
    // Field detail: buka kutip CSV, kembalikan "" → ", lalu parse JSON-nya.
    const detailField = rows[2].slice('2026-12-06T00:01:00.000Z,tool.run,'.length);
    expect(detailField.startsWith('"') && detailField.endsWith('"')).toBe(true);
    const parsedDetail = JSON.parse(detailField.slice(1, -1).replace(/""/g, '"')) as Record<string, unknown>;
    expect(parsedDetail).toEqual({ tool: 'run_nmap', target: '127.0.0.1', note: 'a,b "c"' });
  });

  it('log kosong → hanya header', () => {
    expect(auditLogToCsv([]).trim()).toBe('ts,event,detail');
  });

  it('auditLogToFormat memilih sesuai format', () => {
    expect(auditLogToFormat(lines, 'csv')).toContain('ts,event,detail');
    expect(auditLogToFormat(lines, 'jsonl')).toContain('"event":"tool.run"');
  });
});

describe('auditLogFilename + auditLogInfo', () => {
  it('nama file per format', () => {
    expect(auditLogFilename(new Date(2026, 11, 6), 'jsonl')).toBe('bountyswarm-audit-2026-12-06.jsonl');
    expect(auditLogFilename(new Date(2026, 11, 6), 'csv')).toBe('bountyswarm-audit-2026-12-06.csv');
  });

  it('info: jumlah + rentang waktu', () => {
    expect(auditLogInfo(lines)).toEqual({ lines: 2, firstTs: '2026-12-06T00:00:00.000Z', lastTs: '2026-12-06T00:01:00.000Z' });
    expect(auditLogInfo([])).toEqual({ lines: 0, firstTs: null, lastTs: null });
  });
});
