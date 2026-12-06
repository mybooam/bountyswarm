import { describe, it, expect } from 'vitest';
import {
  createReportIntent,
  submitToHackerOne,
  submitToHackerOneWithAttachments,
  uploadIntentAttachments,
  validateAttachmentFiles,
  HackerOneError,
  type AttachmentFile,
} from '../electron/integrations/hackerone';

const CREDS = { username: 'api-user', token: 'api-token' };
const enc = new TextEncoder();
const file = (name: string, text: string): AttachmentFile => ({ fileName: name, data: enc.encode(text) });

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** Mock fetch: intent → upload (multipart) → create report; mencatat semua request. */
function mockFetch(opts: { intentFails?: boolean; uploadFails?: boolean } = {}) {
  const calls: Array<{ url: string; method: string; bodyText: string; formFiles: string[] }> = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    let bodyText = '';
    const formFiles: string[] = [];
    const body = init?.body;
    if (body instanceof FormData) {
      for (const [key, value] of body.entries()) {
        if (value instanceof File) formFiles.push(`${key}:${value.name}:${await value.text()}`);
      }
    } else if (typeof body === 'string') {
      bodyText = body;
    }
    calls.push({ url: u, method: init?.method ?? 'GET', bodyText, formFiles });
    if (u.endsWith('/v1/hackers/report_intents') && init?.method === 'POST') {
      if (opts.intentFails) return jsonResponse(422, { errors: [{ detail: 'Report Assistant is not enabled for this program.' }] });
      return jsonResponse(201, { data: { id: '77', type: 'report-intent' } });
    }
    if (u.endsWith('/v1/hackers/report_intents/77/attachments')) {
      if (opts.uploadFails) return jsonResponse(500, { errors: [{ detail: 'boom' }] });
      return jsonResponse(201, {
        data: [
          { id: '901', type: 'attachment', attributes: { file_name: 'bukti.png', file_size: 4 } },
          { id: '902', type: 'attachment', attributes: { file_name: 'log.txt', file_size: 3 } },
        ],
      });
    }
    if (u.endsWith('/v1/hackers/reports')) {
      return jsonResponse(201, { data: { id: '1234567', type: 'report' } });
    }
    return jsonResponse(404, { errors: [{ detail: 'not found' }] });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe('validateAttachmentFiles', () => {
  it('menolak file kosong, terlalu besar, dan lebih dari 5 file', () => {
    expect(() => validateAttachmentFiles([file('kosong.txt', '')])).toThrow(/kosong/);
    expect(() => validateAttachmentFiles([{ fileName: 'besar.bin', data: new Uint8Array(10 * 1024 * 1024 + 1) }])).toThrow(/terlalu besar/);
    expect(() => validateAttachmentFiles(Array.from({ length: 6 }, (_, i) => file(`f${i}.txt`, 'x')))).toThrow(/Maksimal 5/);
    expect(() => validateAttachmentFiles([{ fileName: '../jahat.txt', data: enc.encode('x') }])).toThrow(/tidak valid/);
  });
});

describe('aliran lampiran HackerOne', () => {
  it('intent → upload multipart files[] → create report dengan attachment_ids + {F<id>}', async () => {
    const { fetchFn, calls } = mockFetch();
    const result = await submitToHackerOneWithAttachments(
      CREDS,
      { teamHandle: 'acme', title: 'XSS di pencarian', vulnerabilityInformation: 'Langkah reproduksi yang cukup panjang untuk lolos validasi minimal lima puluh karakter.' },
      [file('bukti.png', 'PNG!'), file('log.txt', 'log')],
      { baseUrl: 'http://127.0.0.1:18081', fetchFn },
    );
    expect(result.reportId).toBe('1234567');
    expect(result.url).toBe('https://hackerone.com/reports/1234567');
    expect(result.attachmentIds).toEqual(['901', '902']);
    expect(result.failedAttachments).toEqual([]);
    expect(result.attachmentsSkipped).toBe(false);

    const upload = calls.find((c) => c.url.endsWith('/attachments'));
    expect(upload).toBeDefined();
    expect(upload!.formFiles).toHaveLength(2);
    expect(upload!.formFiles[0]).toContain('files[]:bukti.png:PNG!');
    expect(upload!.formFiles[1]).toContain('files[]:log.txt:log');

    const create = calls.find((c) => c.url.endsWith('/v1/hackers/reports'));
    const payload = JSON.parse(create!.bodyText) as { data: { attributes: Record<string, unknown> } };
    expect(payload.data.attributes.attachment_ids).toEqual(['901', '902']);
    expect(payload.data.attributes.vulnerability_information as string).toContain('{F901} bukti.png');
    expect(payload.data.attributes.vulnerability_information as string).toContain('{F902} log.txt');
    expect(payload.data.attributes.severity_rating).toBe('medium');
  });

  it('intent gagal (Report Assistant tidak aktif) → laporan tetap terkirim tanpa lampiran', async () => {
    const { fetchFn, calls } = mockFetch({ intentFails: true });
    const result = await submitToHackerOneWithAttachments(
      CREDS,
      { teamHandle: 'acme', title: 'XSS di pencarian', vulnerabilityInformation: 'Langkah reproduksi yang cukup panjang untuk lolos validasi minimal lima puluh karakter.' },
      [file('bukti.png', 'PNG!')],
      { baseUrl: 'http://127.0.0.1:18081', fetchFn },
    );
    expect(result.reportId).toBe('1234567');
    expect(result.attachmentsSkipped).toBe(true);
    expect(result.attachmentIds).toEqual([]);
    expect(result.failedAttachments).toHaveLength(1);
    expect(result.failedAttachments[0].error).toMatch(/Report Assistant/);
    const create = calls.find((c) => c.url.endsWith('/v1/hackers/reports'));
    const payload = JSON.parse(create!.bodyText) as { data: { attributes: Record<string, unknown> } };
    expect(payload.data.attributes.attachment_ids).toBeUndefined();
  });

  it('upload gagal → laporan tetap terkirim, kegagalan tercatat', async () => {
    const { fetchFn } = mockFetch({ uploadFails: true });
    const result = await submitToHackerOneWithAttachments(
      CREDS,
      { teamHandle: 'acme', title: 'XSS di pencarian', vulnerabilityInformation: 'Langkah reproduksi yang cukup panjang untuk lolos validasi minimal lima puluh karakter.' },
      [file('bukti.png', 'PNG!')],
      { baseUrl: 'http://127.0.0.1:18081', fetchFn },
    );
    expect(result.reportId).toBe('1234567');
    expect(result.attachmentsSkipped).toBe(false);
    expect(result.attachmentIds).toEqual([]);
    expect(result.failedAttachments).toHaveLength(1);
  });

  it('createReportIntent + uploadIntentAttachments berdiri sendiri', async () => {
    const { fetchFn } = mockFetch();
    const intentId = await createReportIntent(CREDS, 'acme', 'deskripsi', { baseUrl: 'http://127.0.0.1:18081', fetchFn });
    expect(intentId).toBe('77');
    const refs = await uploadIntentAttachments(CREDS, intentId, [file('bukti.png', 'PNG!'), file('log.txt', 'log')], {
      baseUrl: 'http://127.0.0.1:18081',
      fetchFn,
    });
    expect(refs).toEqual([
      { id: '901', fileName: 'bukti.png' },
      { id: '902', fileName: 'log.txt' },
    ]);
  });

  it('submitToHackerOne tanpa lampiran tidak mengirim attachment_ids', async () => {
    const { fetchFn, calls } = mockFetch();
    await submitToHackerOne(
      CREDS,
      { teamHandle: 'acme', title: 'XSS', vulnerabilityInformation: 'Langkah reproduksi yang cukup panjang untuk lolos validasi minimal lima puluh karakter.' },
      { baseUrl: 'http://127.0.0.1:18081', fetchFn },
    );
    const create = calls.find((c) => c.url.endsWith('/v1/hackers/reports'));
    const payload = JSON.parse(create!.bodyText) as { data: { attributes: Record<string, unknown> } };
    expect(payload.data.attributes.attachment_ids).toBeUndefined();
    expect(payload.data.attributes.vulnerability_information as string).not.toContain('{F');
  });

  it('kredensial salah di intent → HackerOneError 401', async () => {
    const fetchFn = (async () => jsonResponse(401, { errors: [{ detail: 'unauthorized' }] })) as unknown as typeof fetch;
    await expect(createReportIntent(CREDS, 'acme', 'x', { baseUrl: 'http://x', fetchFn })).rejects.toThrow(HackerOneError);
  });
});
