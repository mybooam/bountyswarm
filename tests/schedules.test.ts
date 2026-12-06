import { describe, it, expect } from 'vitest';
import { buildScheduleSteps, computeNextRun, isScheduleDue, validateSchedule, type Schedule } from '../src/schedules/schedules';

// Waktu lokal dibuat eksplisit agar tes tidak bergantung zona waktu mesin.
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi);

const base = (over: Partial<Schedule> = {}): Schedule => ({
  id: 's1',
  name: 'Harian',
  target: '127.0.0.1',
  tools: ['nmap'],
  cadence: 'daily',
  timeOfDay: '02:00',
  daysOfWeek: [],
  enabled: true,
  createdAt: 0,
  lastRunAt: null,
  nextRunAt: 0,
  ...over,
});

describe('computeNextRun', () => {
  it('harian: jam masih depan → hari ini', () => {
    expect(computeNextRun(base(), at(2026, 12, 6, 1, 0))).toBe(at(2026, 12, 6, 2, 0).getTime());
  });

  it('harian: jam sudah lewat → besok', () => {
    expect(computeNextRun(base(), at(2026, 12, 6, 3, 0))).toBe(at(2026, 12, 7, 2, 0).getTime());
  });

  it('harian: tepat di jamnya → besok (strictly setelah)', () => {
    expect(computeNextRun(base(), at(2026, 12, 6, 2, 0))).toBe(at(2026, 12, 7, 2, 0).getTime());
  });

  it('mingguan: hari ini cocok + jam depan → hari ini', () => {
    // 2026-12-06 adalah Minggu (0).
    expect(computeNextRun(base({ cadence: 'weekly', daysOfWeek: [0, 3] }), at(2026, 12, 6, 1, 0))).toBe(at(2026, 12, 6, 2, 0).getTime());
  });

  it('mingguan: hari ini cocok tapi jam lewat → hari cocok berikutnya', () => {
    // Minggu jam lewat → Rabu (3) berikutnya.
    expect(computeNextRun(base({ cadence: 'weekly', daysOfWeek: [0, 3] }), at(2026, 12, 6, 3, 0))).toBe(at(2026, 12, 9, 2, 0).getTime());
  });

  it('mingguan: tidak ada hari cocok minggu ini → minggu depan', () => {
    expect(computeNextRun(base({ cadence: 'weekly', daysOfWeek: [5] }), at(2026, 12, 6, 1, 0))).toBe(at(2026, 12, 11, 2, 0).getTime());
  });
});

describe('isScheduleDue', () => {
  it('aktif + nextRunAt lewat → jatuh tempo; nonaktif tidak', () => {
    const s = base({ nextRunAt: 1000 });
    expect(isScheduleDue(s, 1001)).toBe(true);
    expect(isScheduleDue(s, 999)).toBe(false);
    expect(isScheduleDue({ ...s, enabled: false }, 1001)).toBe(false);
  });
});

describe('validateSchedule', () => {
  it('input valid → nextRunAt terhitung', () => {
    const s = validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00' }, at(2026, 12, 6, 1, 0).getTime());
    expect(s.nextRunAt).toBe(at(2026, 12, 6, 2, 0).getTime());
    expect(s.enabled).toBe(true);
  });

  it('menolak: nama kosong, jam salah, mingguan tanpa hari', () => {
    expect(() => validateSchedule({ name: '', target: '127.0.0.1', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00' })).toThrow(/Nama/);
    expect(() => validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['nmap'], cadence: 'daily', timeOfDay: '25:00' })).toThrow(/Jam/);
    expect(() => validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['nmap'], cadence: 'weekly', timeOfDay: '02:00', daysOfWeek: [] })).toThrow(/hari/);
  });

  it('menolak: nuclei tanpa URL, sqlmap tanpa parameter GET', () => {
    expect(() => validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['nuclei'], cadence: 'daily', timeOfDay: '02:00' })).toThrow(/http/);
    expect(() => validateSchedule({ name: 'X', target: 'https://example.com/', tools: ['sqlmap'], cadence: 'daily', timeOfDay: '02:00' })).toThrow(/GET/);
  });

  it('menolak: tanpa tool, tool tidak dikenal', () => {
    expect(() => validateSchedule({ name: 'X', target: '127.0.0.1', tools: [], cadence: 'daily', timeOfDay: '02:00' })).toThrow(/tool/);
    expect(() => validateSchedule({ name: 'X', target: '127.0.0.1', tools: ['zap'], cadence: 'daily', timeOfDay: '02:00' })).toThrow(/tidak dikenal/);
  });
});

describe('buildScheduleSteps', () => {
  it('satu langkah per tool, templates nuclei default, requiresApproval true', () => {
    const steps = buildScheduleSteps(base({ tools: ['nmap', 'nuclei'], target: 'https://example.com/?id=1' }));
    expect(steps).toHaveLength(2);
    expect(steps[0].tool).toBe('nmap');
    expect(steps[0].target).toBe('https://example.com/?id=1');
    expect(steps[1].tool).toBe('nuclei');
    expect(steps[1].templates).toBe('http/technologies');
    expect(steps.every((s) => s.requiresApproval)).toBe(true);
  });
});
