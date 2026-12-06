import { describe, it, expect, vi } from 'vitest';
import {
  CodedError,
  ERROR_STRINGS,
  errorMessage,
  translateIpcError,
  type ErrorCode,
} from '../src/i18n/errors';
import { validateScopeFile } from '../src/scope/scope';
import { validateNmapArgs } from '../src/tools/nmap';
import { validateSchedule } from '../src/schedules/schedules';
import { validateBackupFile } from '../src/backup/backup';
import { HackerOneError } from '../electron/integrations/hackerone';
import { McpClientError } from '../electron/mcp/client';
import { NmapError } from '../electron/mcp/nmap';
import { runExecutorStep } from '../src/agents/crew';
import type { PlanStep } from '../electron/preload';

const NMAP_STEP: PlanStep = { id: 's1', title: 'Port scan localhost', tool: 'nmap', target: 'localhost', requiresApproval: true };

describe('errors — katalog', () => {
  it('paritas ID/EN: setiap kode ada di kedua bahasa, tak ada yang kosong', () => {
    const idCodes = Object.keys(ERROR_STRINGS.id);
    const enCodes = Object.keys(ERROR_STRINGS.en);
    expect(enCodes.sort()).toEqual(idCodes.sort());
    expect(idCodes.length).toBeGreaterThan(90);
    for (const code of idCodes) {
      expect(ERROR_STRINGS.id[code as ErrorCode].trim().length).toBeGreaterThan(0);
      expect(ERROR_STRINGS.en[code as ErrorCode].trim().length).toBeGreaterThan(0);
    }
  });

  it('kode tak dikenal → kodenya sendiri', () => {
    expect(errorMessage('bukan.kode' as ErrorCode, 'en')).toBe('bukan.kode');
    expect(errorMessage('bukan.kode' as ErrorCode, 'id')).toBe('bukan.kode');
  });

  it('interpolasi params {var}', () => {
    expect(errorMessage('scope.duplicateHandle', 'id', { handle: 'acme' })).toBe('Scope: handle duplikat: acme.');
    expect(errorMessage('scope.duplicateHandle', 'en', { handle: 'acme' })).toBe('Scope: duplicate handle: acme.');
    expect(errorMessage('scope.invalidDomain', 'en', { handle: 'acme', domain: 'x' })).toContain('acme');
    expect(errorMessage('scope.invalidDomain', 'en', { handle: 'acme' })).toContain('{domain}');
  });

  it('label aksi HackerOne diterjemahkan di dalam template {action}', () => {
    expect(errorMessage('h1.notFound', 'id', { action: 'import' })).toBe('Impor laporan HackerOne gagal: tidak ditemukan (404).');
    expect(errorMessage('h1.notFound', 'en', { action: 'import' })).toBe('Importing HackerOne reports failed: not found (404).');
  });
});

describe('errors — CodedError + translateIpcError', () => {
  it('CodedError membawa code + params; pesannya teks Indonesia', () => {
    const e = new CodedError('scope.duplicateHandle', { handle: 'acme' });
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('scope.duplicateHandle');
    expect(e.params).toEqual({ handle: 'acme' });
    expect(e.message).toBe('Scope: handle duplikat: acme.');
  });

  it('translateIpcError: CodedError → Error biasa berbahasa aktif', () => {
    const e = new CodedError('scope.duplicateHandle', { handle: 'acme' });
    const en = translateIpcError(e, 'en');
    expect(en).toBeInstanceOf(Error);
    expect(en).not.toBeInstanceOf(CodedError);
    expect((en as Error).message).toBe('Scope: duplicate handle: acme.');
    expect((translateIpcError(e, 'id') as Error).message).toBe('Scope: handle duplikat: acme.');
  });

  it('translateIpcError: error biasa diteruskan apa adanya', () => {
    const plain = new Error('upstream English boom');
    expect(translateIpcError(plain, 'en')).toBe(plain);
    expect(translateIpcError('bukan-error', 'en')).toBe('bukan-error');
    expect(translateIpcError(null, 'id')).toBeNull();
  });
});

describe('errors — validator membawa kode', () => {
  it('scope: handle duplikat → CodedError scope.duplicateHandle', () => {
    try {
      validateScopeFile({ programs: [
        { handle: 'acme', domains: ['a.com'], tools: ['nmap'] },
        { handle: 'acme', domains: ['b.com'], tools: ['nmap'] },
      ] });
      throw new Error('seharusnya melempar');
    } catch (e) {
      expect(e).toBeInstanceOf(CodedError);
      expect((e as CodedError).code).toBe('scope.duplicateHandle');
    }
  });

  it('nmap: ports tidak valid → CodedError nmap.invalidPorts', () => {
    expect(() => validateNmapArgs({ target: 'localhost', ports: 'abc' })).toThrowError(CodedError);
    try {
      validateNmapArgs({ target: 'localhost', ports: 'abc' });
    } catch (e) {
      expect((e as CodedError).code).toBe('nmap.invalidPorts');
    }
  });

  it('jadwal: jam tidak valid → CodedError schedule.invalidTime', () => {
    try {
      validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['nmap'], cadence: 'daily', timeOfDay: '25:00' });
    } catch (e) {
      expect((e as CodedError).code).toBe('schedule.invalidTime');
    }
  });

  it('backup: validateBackupFile menerjemahkan daftar error sesuai lang', () => {
    const bad = { app: 'BukanBountySwarm', version: 99, exportedAt: 'x', scope: null, scans: null, schedules: null, settings: null, auditLog: null };
    const id = validateBackupFile(bad);
    const en = validateBackupFile(bad, 'en');
    expect(id.ok).toBe(false);
    expect(en.ok).toBe(false);
    if (!id.ok && !en.ok) {
      expect(id.errors.join(' ')).toMatch(/bukan cadangan BountySwarm/);
      expect(en.errors.join(' ')).toMatch(/not a BountySwarm backup/);
      expect(en.errors.join(' ')).not.toMatch(/Riwayat|Pengaturan/);
    }
  });
});

describe('errors — kelas domain tetap instanceof + membawa kode', () => {
  it('HackerOneError extends CodedError, status dipertahankan', () => {
    const e = new HackerOneError('h1.missingCreds', undefined, 401);
    expect(e).toBeInstanceOf(HackerOneError);
    expect(e).toBeInstanceOf(CodedError);
    expect(e.code).toBe('h1.missingCreds');
    expect(e.status).toBe(401);
    expect((translateIpcError(e, 'en') as Error).message).toMatch(/not saved yet/);
  });

  it('McpClientError + NmapError membawa kode', () => {
    expect(new McpClientError('mcp.unauthorized').code).toBe('mcp.unauthorized');
    expect(new NmapError('tool.nmapTimeout').code).toBe('tool.nmapTimeout');
    expect((translateIpcError(new NmapError('tool.nmapTimeout'), 'en') as Error).message).toMatch(/timed out/);
  });
});

describe('errors — executor menerjemahkan hasil tool', () => {
  it('ditolak Bos → pesan Inggris bila lang en', async () => {
    const res = await runExecutorStep(NMAP_STEP, {
      requestApproval: async () => ({ approved: false }),
      callTool: vi.fn(),
    }, 'en');
    expect(res.status).toBe('denied');
    expect(res.error).toMatch(/Boss declined/);
  });

  it('kode dari MCP (tool timeout) diterjemahkan ke bahasa aktif', async () => {
    const res = await runExecutorStep(NMAP_STEP, {
      requestApproval: async () => ({ approved: true, approvalToken: 'tok' }),
      callTool: async () => ({ ok: false, code: 'tool.nmapTimeout' }),
    }, 'en');
    expect(res.status).toBe('failed');
    expect(res.error).toMatch(/nmap timed out/);
  });

  it('validasi args gagal → pesan Inggris bila lang en, Indonesia bila id', async () => {
    const bad: PlanStep = { id: 's2', title: 'Template scan', tool: 'nuclei', target: 'bukan-url', requiresApproval: true };
    const en = await runExecutorStep(bad, { requestApproval: vi.fn(), callTool: vi.fn() }, 'en');
    const id = await runExecutorStep(bad, { requestApproval: vi.fn(), callTool: vi.fn() }, 'id');
    expect(en.error).toMatch(/not a valid URL/);
    expect(id.error).toMatch(/bukan URL yang valid/);
  });
});
