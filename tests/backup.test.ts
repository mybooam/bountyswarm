import { describe, it, expect } from 'vitest';
import {
  auditLinesToAppend,
  backupFilename,
  buildBackupFile,
  MAX_AUDIT_LINES_IN_BACKUP,
  validateBackupFile,
  type BackupFile,
} from '../src/backup/backup';

const validParts = () => ({
  scope: { programs: [{ handle: 'acme', domains: ['example.com'], tools: ['nmap' as const] }] },
  scans: [
    {
      id: 'r1',
      createdAt: 1000,
      target: '127.0.0.1',
      program: null,
      source: 'llm',
      steps: [],
      findings: [{ title: 'Port 22 terbuka', severity: 'medium' as const, confidence: 'high' as const }],
      discarded: [],
      reportMarkdown: '# Laporan',
    },
  ],
  schedules: [],
  settings: { notificationsEnabled: true, theme: 'system' as const, focusMode: false, updatesEnabled: true, panelThemes: {}, language: 'id' as const, accent: { kind: 'preset', preset: 'blue' } as const, highContrast: 'auto' as const, fontSize: 'medium' as const },
  auditLog: [{ ts: '2026-12-06T00:00:00.000Z', event: 'app.start', detail: {} }],
});

function validBackup(): BackupFile {
  return buildBackupFile(validParts());
}

describe('buildBackupFile', () => {
  it('bentuk file cadangan lengkap + versi 1', () => {
    const b = validBackup();
    expect(b.app).toBe('BountySwarm');
    expect(b.version).toBe(1);
    expect(typeof b.exportedAt).toBe('number');
    expect(b.scans).toHaveLength(1);
    expect(b.auditLog).toHaveLength(1);
  });

  it('audit log dipangkas ke 5000 baris terakhir', () => {
    const lines = Array.from({ length: 5002 }, (_, i) => ({ ts: `t${i}`, event: 'x' }));
    const b = buildBackupFile({ ...validParts(), auditLog: lines });
    expect(b.auditLog).toHaveLength(MAX_AUDIT_LINES_IN_BACKUP);
    expect(b.auditLog[0].ts).toBe('t2');
  });
});

describe('backupFilename', () => {
  it('format bountyswarm-cadangan-YYYY-MM-DD.json', () => {
    expect(backupFilename(new Date(2026, 11, 6))).toBe('bountyswarm-cadangan-2026-12-06.json');
  });
});

describe('validateBackupFile', () => {
  it('cadangan valid lolos', () => {
    const r = validateBackupFile(validBackup());
    expect(r.ok).toBe(true);
  });

  it('cadangan lama tanpa updatesEnabled tetap bisa dipulihkan (default true)', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).updatesEnabled;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.updatesEnabled).toBe(true);
  });

  it('cadangan lama tanpa panelThemes tetap bisa dipulihkan (default {})', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).panelThemes;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.panelThemes).toEqual({});
  });

  it('cadangan lama tanpa language tetap bisa dipulihkan (default id)', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).language;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.language).toBe('id');
  });

  it('cadangan lama tanpa accent tetap bisa dipulihkan (default preset biru)', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).accent;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.accent).toEqual({ kind: 'preset', preset: 'blue' });
  });

  it('cadangan lama tanpa highContrast tetap bisa dipulihkan (default auto)', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).highContrast;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.highContrast).toBe('auto');
  });

  it('cadangan lama highContrast boolean dimigrasikan (true → on, false → auto)', () => {
    const legacyTrue = validBackup();
    (legacyTrue.settings as unknown as Record<string, unknown>).highContrast = true;
    const rTrue = validateBackupFile(legacyTrue);
    expect(rTrue.ok).toBe(true);
    if (rTrue.ok) expect(rTrue.backup.settings.highContrast).toBe('on');
    const legacyFalse = validBackup();
    (legacyFalse.settings as unknown as Record<string, unknown>).highContrast = false;
    const rFalse = validateBackupFile(legacyFalse);
    expect(rFalse.ok).toBe(true);
    if (rFalse.ok) expect(rFalse.backup.settings.highContrast).toBe('auto');
  });

  it('cadangan lama tanpa fontSize tetap bisa dipulihkan (default medium)', () => {
    const legacy = validBackup();
    delete (legacy.settings as unknown as Record<string, unknown>).fontSize;
    const r = validateBackupFile(legacy);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.fontSize).toBe('medium');
  });

  it('cadangan dengan fontSize tak valid dipulihkan sebagai medium', () => {
    const bad = validBackup();
    (bad.settings as unknown as Record<string, unknown>).fontSize = 'huge';
    const r = validateBackupFile(bad);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.fontSize).toBe('medium');
  });

  it('cadangan dengan accent tak valid dipulihkan sebagai preset biru', () => {
    const bad = validBackup();
    (bad.settings as unknown as Record<string, unknown>).accent = { kind: 'custom', hex: 'xx' };
    const r = validateBackupFile(bad);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.accent).toEqual({ kind: 'preset', preset: 'blue' });
  });

  it('cadangan dengan language tak dikenal dipulihkan sebagai id', () => {
    const bad = validBackup();
    (bad.settings as unknown as Record<string, unknown>).language = 'fr';
    const r = validateBackupFile(bad);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.backup.settings.language).toBe('id');
  });

  it('bukan objek / app salah / versi salah ditolak', () => {
    expect(validateBackupFile(null).ok).toBe(false);
    expect(validateBackupFile({ ...validBackup(), app: 'Lain' }).ok).toBe(false);
    expect(validateBackupFile({ ...validBackup(), version: 2 }).ok).toBe(false);
  });

  it('bagian rusak ditolak dengan pesan yang menyebut bagiannya', () => {
    const badScope = validateBackupFile({ ...validBackup(), scope: { programs: 'bukan-array' } });
    expect(badScope.ok).toBe(false);
    if (!badScope.ok) expect(badScope.errors.join(' ')).toMatch(/Scope/);

    const badScan = validateBackupFile({ ...validBackup(), scans: [{ id: '', createdAt: 'x' }] });
    expect(badScan.ok).toBe(false);
    if (!badScan.ok) expect(badScan.errors.join(' ')).toMatch(/Riwayat/);

    const badSettings = validateBackupFile({ ...validBackup(), settings: { theme: 'ungu' } });
    expect(badSettings.ok).toBe(false);
    if (!badSettings.ok) expect(badSettings.errors.join(' ')).toMatch(/Pengaturan/);

    const badAudit = validateBackupFile({ ...validBackup(), auditLog: [{ ts: 1, event: 'x' }] });
    expect(badAudit.ok).toBe(false);
    if (!badAudit.ok) expect(badAudit.errors.join(' ')).toMatch(/Audit/);
  });

  it('beberapa kesalahan dikumpulkan sekaligus', () => {
    const r = validateBackupFile({ ...validBackup(), scope: null, settings: null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe('auditLinesToAppend', () => {
  it('baris yang sudah ada dilewati, yang baru ditambahkan', () => {
    const existing = ['{"ts":"t1","event":"app.start","detail":{}}'];
    const backup = [
      { ts: 't1', event: 'app.start', detail: {} },
      { ts: 't2', event: 'scan.recorded', detail: {} },
    ];
    const out = auditLinesToAppend(existing, backup);
    expect(out).toHaveLength(1);
    expect(out[0].event).toBe('scan.recorded');
  });
});
