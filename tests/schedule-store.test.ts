import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSchedules, saveSchedules } from '../electron/schedulesStore';
import type { Schedule } from '../src/schedules/schedules';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bountyswarm-schedules-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const sched = (id: string): Schedule => ({
  id,
  name: 'Harian',
  target: '127.0.0.1',
  tools: ['nmap'],
  cadence: 'daily',
  timeOfDay: '02:00',
  daysOfWeek: [],
  enabled: true,
  createdAt: 1000,
  lastRunAt: null,
  nextRunAt: 2000,
});

describe('schedulesStore', () => {
  it('tanpa file → daftar kosong', async () => {
    expect(await loadSchedules(dir)).toEqual([]);
  });

  it('save → load kembali sama', async () => {
    const saved = await saveSchedules(dir, [sched('s1'), sched('s2')]);
    expect(saved).toHaveLength(2);
    expect(await loadSchedules(dir)).toEqual(saved);
  });

  it('file rusak → error jelas', async () => {
    writeFileSync(join(dir, 'schedules.json'), '{"schedules": "bukan-array"}');
    await expect(loadSchedules(dir)).rejects.toThrow(/rusak/);
  });
});
