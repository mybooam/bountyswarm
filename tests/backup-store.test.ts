import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendAuditLines, readAuditLog, readBackupParts } from '../electron/backupStore';
import { saveScope } from '../electron/scopeStore';
import { saveSchedules } from '../electron/schedulesStore';
import { saveHistory } from '../electron/scanHistory';
import { saveSettings } from '../electron/settingsStore';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-backup-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('backupStore', () => {
  it('roundtrip: tulis bagian → baca kembali sebagai cadangan', async () => {
    await saveScope(dir, { programs: [{ handle: 'acme', domains: ['example.com'], tools: ['nmap'] }] });
    await saveHistory(dir, [
      {
        id: 'r1',
        createdAt: 1000,
        target: '127.0.0.1',
        program: null,
        source: 'llm',
        steps: [],
        findings: [],
        discarded: [],
        reportMarkdown: '# L',
      },
    ]);
    await saveSchedules(dir, []);
    await saveSettings(dir, { notificationsEnabled: false, theme: 'dark', focusMode: true });
    await appendAuditLines(dir, [{ ts: '2026-12-06T00:00:00.000Z', event: 'app.start' }]);

    const { parts, warnings } = await readBackupParts(dir);
    expect(warnings).toEqual([]);
    expect(parts.scope.programs).toHaveLength(1);
    expect(parts.scans).toHaveLength(1);
    expect(parts.settings.theme).toBe('dark');
    expect(parts.settings.focusMode).toBe(true);
    expect(parts.auditLog).toHaveLength(1);
    expect(parts.auditLog[0].event).toBe('app.start');
  });

  it('tanpa file → bagian kosong, tanpa peringatan (mesin baru)', async () => {
    const { parts, warnings } = await readBackupParts(dir);
    expect(parts.scans).toEqual([]);
    expect(parts.schedules).toEqual([]);
    expect(parts.scope.programs).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('file rusak → bagian itu kosong + peringatan', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'scope.json'), '{rusak');
    const { parts, warnings } = await readBackupParts(dir);
    expect(parts.scope.programs).toEqual([]);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).toMatch(/Scope/);
  });

  it('audit: append lalu baca kembali (dedupe di level modul murni)', async () => {
    await appendAuditLines(dir, [{ ts: 't1', event: 'a' }]);
    await appendAuditLines(dir, [{ ts: 't2', event: 'b' }]);
    const { lines, parsed } = await readAuditLog(dir);
    expect(lines).toHaveLength(2);
    expect(parsed.map((p) => p.event)).toEqual(['a', 'b']);
  });
});
