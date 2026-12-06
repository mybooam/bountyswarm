import { describe, it, expect } from 'vitest';
import {
  listMyReports,
  parseMyReportsPage,
  validateImportedReports,
  type HackerOneCredentials,
} from '../electron/integrations/hackerone';

const creds: HackerOneCredentials = { username: 'api-user', token: 'tok123' };

const page1 = {
  data: [
    {
      id: '1234567',
      type: 'report',
      attributes: {
        title: 'XSS di halaman pencarian',
        state: 'triaged',
        severity_rating: 'high',
        created_at: '2026-12-01T10:00:00.000Z',
        triaged_at: '2026-12-02T10:00:00.000Z',
        closed_at: null,
        total_awarded_amount: 500,
        url: 'https://hackerone.com/reports/1234567',
      },
      relationships: { team: { data: { type: 'team', attributes: { handle: 'acme' } } } },
    },
    {
      id: '7654321',
      type: 'report',
      attributes: { title: 'Info leak', state: 'weird-state', severity_rating: null, created_at: '2026-11-20T08:00:00.000Z' },
      relationships: {},
    },
  ],
  links: { next: 'https://api.hackerone.com/v1/hackers/me/reports?page[number]=2&page[size]=25' },
};

const page2 = {
  data: [
    {
      id: '1234567',
      type: 'report',
      attributes: { title: 'XSS di halaman pencarian (duplikat halaman)', state: 'resolved', severity_rating: 'high', created_at: '2026-12-01T10:00:00.000Z' },
    },
    {
      id: '999',
      type: 'report',
      attributes: { title: 'Laporan lama', state: 'resolved', severity_rating: 'medium', created_at: '2026-10-01T00:00:00.000Z' },
      relationships: { program: { data: { type: 'team', attributes: { handle: 'globex' } } } },
    },
  ],
  links: { next: null },
};

function stubFetch(pages: Record<string, unknown>, status = 200) {
  return async (url: string | { toString(): string }) => {
    const key = String(url);
    const body = pages[key] ?? pages['*'];
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(body ?? { errors: [{ detail: 'unauthorized' }] }),
    } as unknown as Response;
  };
}

describe('parseMyReportsPage', () => {
  it('halaman lengkap: field terisi + relasi team + next', () => {
    const p = parseMyReportsPage(page1);
    expect(p.reports).toHaveLength(2);
    const [a, b] = p.reports;
    expect(a).toMatchObject({ id: '1234567', title: 'XSS di halaman pencarian', state: 'triaged', severityRating: 'high', teamHandle: 'acme', url: 'https://hackerone.com/reports/1234567' });
    expect(a.totalAwardedAmount).toBe(500);
    expect(a.triagedAt).toBe('2026-12-02T10:00:00.000Z');
    expect(b.state).toBe('unknown');
    expect(b.severityRating).toBe('none');
    expect(b.teamHandle).toBeNull();
    expect(b.url).toBe('https://hackerone.com/reports/7654321');
    expect(p.nextUrl).toContain('page[number]=2');
  });

  it('program handle dari relationships.program', () => {
    const p = parseMyReportsPage(page2);
    expect(p.reports.find((r) => r.id === '999')?.teamHandle).toBe('globex');
    expect(p.nextUrl).toBeNull();
  });

  it('bukan objek / tanpa data → error jelas', () => {
    expect(() => parseMyReportsPage(null)).toThrow(/tidak valid/);
    expect(() => parseMyReportsPage({ data: 'bukan-array' })).toThrow(/tidak valid/);
    expect(() => parseMyReportsPage({ links: {} })).toThrow(/tidak valid/);
  });
});

describe('validateImportedReports', () => {
  it('daftar valid lolos; entri tanpa id ditolak', () => {
    expect(validateImportedReports(parseMyReportsPage(page1).reports)).toHaveLength(2);
    expect(() => validateImportedReports([{ title: 'tanpa id' }])).toThrow(/tidak valid/);
    expect(() => validateImportedReports('bukan-array')).toThrow(/bukan daftar/);
  });
});

describe('listMyReports', () => {
  it('mengikuti paginasi, dedupe id, urut terbaru dulu', async () => {
    const fetchFn = stubFetch({
      'https://api.hackerone.com/v1/hackers/me/reports?page[number]=1&page[size]=25': page1,
      'https://api.hackerone.com/v1/hackers/me/reports?page[number]=2&page[size]=25': page2,
    });
    const reports = await listMyReports(creds, { fetchFn });
    expect(reports.map((r) => r.id)).toEqual(['1234567', '7654321', '999']);
    expect(reports[0].title).toBe('XSS di halaman pencarian');
  });

  it('401 → pesan kredensial yang jelas', async () => {
    const fetchFn = stubFetch({}, 401);
    await expect(listMyReports(creds, { fetchFn })).rejects.toThrow(/menolak kredensial/);
  });

  it('maxPages membatasi halaman yang diambil', async () => {
    let calls = 0;
    const fetchFn = async () => {
      calls += 1;
      return { ok: true, status: 200, text: async () => JSON.stringify(page1) } as unknown as Response;
    };
    await listMyReports(creds, { fetchFn, maxPages: 1 });
    expect(calls).toBe(1);
  });
});
