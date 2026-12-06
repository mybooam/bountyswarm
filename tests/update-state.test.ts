import { describe, it, expect } from 'vitest';
import { applyUpdateEvent, formatUpdateStatus, initialUpdateState } from '../src/updates/updateState';

describe('updateState', () => {
  it('alur bahagia: idle → checking → available → downloading → downloaded', () => {
    let s = initialUpdateState('0.1.0');
    expect(s.status).toBe('idle');
    s = applyUpdateEvent(s, { type: 'checking' }, 1000);
    expect(s.status).toBe('checking');
    s = applyUpdateEvent(s, { type: 'available', version: '0.2.0' }, 2000);
    expect(s.status).toBe('available');
    expect(s.availableVersion).toBe('0.2.0');
    expect(s.lastCheckedAt).toBe(2000);
    s = applyUpdateEvent(s, { type: 'progress', percent: 42.4 }, 3000);
    expect(s.status).toBe('downloading');
    expect(s.percent).toBe(42);
    s = applyUpdateEvent(s, { type: 'downloaded' }, 4000);
    expect(s.status).toBe('downloaded');
    expect(s.percent).toBe(100);
  });

  it('tidak ada pembaruan → up-to-date, versi tersedia dihapus', () => {
    let s = initialUpdateState('0.1.0');
    s = applyUpdateEvent(s, { type: 'available', version: '0.2.0' }, 1000);
    s = applyUpdateEvent(s, { type: 'not-available' }, 2000);
    expect(s.status).toBe('up-to-date');
    expect(s.availableVersion).toBeUndefined();
    expect(s.lastCheckedAt).toBe(2000);
  });

  it('error menyimpan pesan + waktu pemeriksaan', () => {
    let s = initialUpdateState('0.1.0');
    s = applyUpdateEvent(s, { type: 'error', message: 'Repo belum ada (404)' }, 5000);
    expect(s.status).toBe('error');
    expect(s.error).toBe('Repo belum ada (404)');
    expect(s.lastCheckedAt).toBe(5000);
    expect(formatUpdateStatus(s)).toContain('Repo belum ada (404)');
  });

  it('persen dibatasi 0–100', () => {
    const s = applyUpdateEvent(initialUpdateState('0.1.0'), { type: 'progress', percent: 250 });
    expect(s.percent).toBe(100);
  });

  it('format status tiap keadaan (bahasa Indonesia)', () => {
    expect(formatUpdateStatus(initialUpdateState('0.1.0'))).toContain('Belum pernah memeriksa');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'checking' })).toContain('Memeriksa pembaruan');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'available', availableVersion: '0.2.0' })).toContain('v0.2.0');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'up-to-date' })).toContain('sudah terbaru');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'downloaded', availableVersion: '0.2.0' })).toContain('siap dipasang');
  });

  it('Fase 24 — format status dalam bahasa Inggris bila lang=en', () => {
    expect(formatUpdateStatus(initialUpdateState('0.1.0'), 'en')).toContain('Never checked for updates');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'checking' }, 'en')).toContain('Checking for updates');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'up-to-date' }, 'en')).toContain('up to date');
    expect(formatUpdateStatus({ ...initialUpdateState('0.1.0'), status: 'available', availableVersion: '0.2.0' }, 'en')).toContain('Update available: v0.2.0');
  });
});
