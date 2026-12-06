import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  parseHackerOneCredentials,
  serializeHackerOneCredentials,
  submitToHackerOne,
} from '../electron/integrations/hackerone';

const CREDS = { username: 'api-user-123', token: 'token-abc' };
const INPUT = {
  teamHandle: 'contoh-program',
  title: 'SQL injection pada /cari',
  vulnerabilityInformation: 'x'.repeat(100),
  severityRating: 'high' as const,
};

describe('HackerOne credentials', () => {
  it('round-trips through serialize/parse', () => {
    expect(parseHackerOneCredentials(serializeHackerOneCredentials(CREDS))).toEqual(CREDS);
  });

  it('rejects missing or broken stored values', () => {
    expect(() => parseHackerOneCredentials(null)).toThrow(/belum disimpan/);
    expect(() => parseHackerOneCredentials('bukan-json')).toThrow(/rusak/);
    expect(() => parseHackerOneCredentials(JSON.stringify({ username: 'x' }))).toThrow(/tidak lengkap/);
  });
});

describe('submitToHackerOne (mocked HTTP)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('POSTs the documented JSON:API shape with Basic auth and returns the report URL', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { id: 987654, type: 'report' } }), { status: 201 }),
    );
    const res = await submitToHackerOne(CREDS, INPUT, { baseUrl: 'https://api.hackerone.com' });
    expect(res).toEqual({ reportId: '987654', url: 'https://hackerone.com/reports/987654' });
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.hackerone.com/v1/hackers/reports');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('api-user-123:token-abc').toString('base64')}`,
    );
    const body = JSON.parse(init.body as string) as { data: { type: string; attributes: Record<string, unknown> } };
    expect(body.data.type).toBe('report');
    expect(body.data.attributes.team_handle).toBe('contoh-program');
    expect(body.data.attributes.severity_rating).toBe('high');
  });

  it('401 explains the credentials were rejected', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ errors: [{ detail: 'Unauthorized' }] }), { status: 401 }),
    );
    await expect(submitToHackerOne(CREDS, INPUT)).rejects.toThrow(/menolak kredensial/);
  });

  it('422 surfaces the validation detail', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ errors: [{ detail: 'team_handle is invalid' }] }), { status: 422 }),
    );
    await expect(submitToHackerOne(CREDS, INPUT)).rejects.toThrow(/team_handle is invalid/);
  });

  it('rejects an empty team_handle before any request', async () => {
    await expect(submitToHackerOne(CREDS, { ...INPUT, teamHandle: '  ' })).rejects.toThrow(/team_handle/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
