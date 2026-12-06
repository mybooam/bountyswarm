/**
 * Integrasi HackerOne — MAIN PROCESS ONLY.
 *
 * API yang dipakai (docs resmi api.hackerone.com, Hacker API v1):
 *   POST https://api.hackerone.com/v1/hackers/reports
 *   Authorization: Basic base64(<API username>:<API token>)
 *   Body: {data: {type: "report", attributes: {
 *     team_handle, title, vulnerability_information, impact,
 *     severity_rating: "none"|"low"|"medium"|"high"|"critical"}}}
 * Username adalah API username yang tampil di samping token (bukan handle hacker).
 * weakness_id / structured_scope_id opsional dan tidak dikirim di Fase 5.
 *
 * Kredensial TIDAK PERNAH ditulis ke log; disimpan terenkripsi di KeyVault
 * (provider 'hackerone') sebagai JSON {"username","token"} dan hanya
 * dibaca di main saat mengirim. Tanpa kredensial tersimpan, pengiriman
 * ditolak sebelum request apa pun dibuat. Pengiriman sungguhan butuh
 * akun + token HackerOne asli milik Bos — di sandbox ini belum pernah
 * diverifikasi live (hanya lewat server stub di verify-phase5/8).
 *
 * LAMPIRAN (Fase 8, docs resmi Hacker API v1):
 *   1. POST /v1/hackers/report_intents {team_handle, description}
 *      → intent id. (Program harus mengaktifkan Report Assistant.)
 *   2. POST /v1/hackers/report_intents/{id}/attachments
 *      multipart/form-data, tiap file sebagai entri `files[]`
 *      → attachment id per file.
 *   3. POST /v1/hackers/reports dengan `attachment_ids: [id, ...]`
 *      (atribut baru sejak Jul 2026) + referensi `{F<id>}` di markdown
 *      supaya lampiran tampil inline. Intent-nya sendiri tidak pernah
 *      di-submit — ia hanya kendaraan upload. Bila pembuatan intent
 *      gagal (mis. Report Assistant tidak aktif), laporan tetap dikirim
 *      TANPA lampiran dan hasilnya mencatat itu secara eksplisit.
 */
import { CodedError, type ErrorCode, type ErrorParams } from '../../src/i18n/errors';

export interface HackerOneCredentials {
  username: string;
  token: string;
}

export type HackerOneSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

export interface HackerOneReportInput {
  teamHandle: string;
  title: string;
  vulnerabilityInformation: string;
  impact?: string;
  severityRating?: HackerOneSeverity;
  /** Lampiran yang sudah diunggah: id + nama file (untuk attachment_ids + {F<id>}). */
  attachmentRefs?: Array<{ id: string; fileName: string }>;
}

export interface HackerOneSubmitResult {
  reportId: string;
  url: string;
}

/** Batas lampiran (penjaga BountySwarm sendiri; HackerOne mungkin menolak file lebih besar). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;

export interface AttachmentFile {
  fileName: string;
  contentType?: string;
  data: Uint8Array;
}

export interface AttachmentFailure {
  fileName: string;
  error: string;
}

export interface HackerOneSubmitWithAttachmentsResult extends HackerOneSubmitResult {
  attachmentIds: string[];
  failedAttachments: AttachmentFailure[];
  /** true bila intent gagal dibuat → laporan dikirim tanpa lampiran. */
  attachmentsSkipped: boolean;
}

export const HACKERONE_API_BASE_URL = 'https://api.hackerone.com';

export class HackerOneError extends CodedError {
  constructor(
    code: ErrorCode,
    params?: ErrorParams,
    public readonly status?: number,
  ) {
    super(code, params);
    this.name = 'HackerOneError';
  }
}

/** Parse kredensial tersimpan (JSON dari KeyVault). */
export function parseHackerOneCredentials(stored: string | null): HackerOneCredentials {
  if (!stored) throw new HackerOneError('h1.missingCreds');
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new HackerOneError('h1.corruptCreds');
  }
  const obj = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const username = typeof obj.username === 'string' ? obj.username.trim() : '';
  const token = typeof obj.token === 'string' ? obj.token.trim() : '';
  if (!username || !token) throw new HackerOneError('h1.incompleteCreds');
  return { username, token };
}

export function serializeHackerOneCredentials(creds: HackerOneCredentials): string {
  return JSON.stringify({ username: creds.username.trim(), token: creds.token.trim() });
}

export async function submitToHackerOne(
  creds: HackerOneCredentials,
  input: HackerOneReportInput,
  opts: { baseUrl?: string; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<HackerOneSubmitResult> {
  const teamHandle = input.teamHandle.trim();
  if (!teamHandle || teamHandle.length > 100) throw new HackerOneError('h1.invalidTeamHandle');
  const title = input.title.trim();
  if (!title || title.length > 500) throw new HackerOneError('h1.invalidTitle');
  const vulnerabilityInformation = input.vulnerabilityInformation.trim();
  if (vulnerabilityInformation.length < 50) throw new HackerOneError('h1.contentTooShort');

  const baseUrl = (opts.baseUrl ?? HACKERONE_API_BASE_URL).replace(/\/$/, '');
  const auth = Buffer.from(`${creds.username}:${creds.token}`).toString('base64');
  const refs = (input.attachmentRefs ?? []).filter((r) => r.id.trim() && r.fileName.trim());
  const vulnerabilityInformationWithRefs =
    refs.length > 0
      ? `${vulnerabilityInformation}\n\n## Lampiran\n${refs.map((r) => `{F${r.id.trim()}} ${r.fileName.trim()}`).join('\n')}`
      : vulnerabilityInformation;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), opts.timeoutMs ?? 60_000);
  try {
    const res = await (opts.fetchFn ?? fetch)(`${baseUrl}/v1/hackers/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        data: {
          type: 'report',
          attributes: {
            team_handle: teamHandle,
            title,
            vulnerability_information: vulnerabilityInformationWithRefs,
            impact: input.impact?.trim() || 'Lihat bagian Impact pada laporan.',
            severity_rating: input.severityRating ?? 'medium',
            ...(refs.length > 0 ? { attachment_ids: refs.map((r) => r.id.trim()) } : {}),
          },
        },
      }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // biarkan data null — error di bawah memakai status saja
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new HackerOneError('h1.badCredentials', undefined, res.status);
      }
      if (res.status === 422) {
        const detail =
          (data as { errors?: { detail?: string }[] } | null)?.errors?.[0]?.detail ??
          (data as { message?: string } | null)?.message ??
          '';
        throw new HackerOneError(detail ? 'h1.submitRejected422' : 'h1.submitRejected422Hint', detail ? { detail: `: ${detail}` } : undefined, 422);
      }
      throw new HackerOneError('h1.httpStatus', { status: res.status, detail: text ? `: ${text.slice(0, 200)}` : '' }, res.status);
    }
    const id = (data as { data?: { id?: string | number } } | null)?.data?.id;
    if (id === undefined || id === null || String(id).trim() === '') {
      throw new HackerOneError('h1.noReportId');
    }
    const reportId = String(id);
    return { reportId, url: `https://hackerone.com/reports/${reportId}` };
  } catch (err) {
    if (err instanceof HackerOneError) throw err;
    const msg = err instanceof Error ? err.message : 'unknown';
    if (/timed out/i.test(msg)) throw new HackerOneError('h1.timeout', { seconds: 60 });
    throw new HackerOneError('h1.unreachable', { detail: msg.slice(0, 200) });
  } finally {
    clearTimeout(timer);
  }
}

/** Validasi lampiran sebelum upload apa pun (nama, ukuran, jumlah). */
export function validateAttachmentFiles(files: AttachmentFile[]): void {
  if (files.length === 0) throw new HackerOneError('h1.noAttachments');
  if (files.length > MAX_ATTACHMENTS) {
    throw new HackerOneError('h1.tooManyAttachmentsChosen', { max: MAX_ATTACHMENTS, count: files.length });
  }
  for (const f of files) {
    const name = f.fileName.trim();
    if (!name || name.includes('/') || name.includes('\\')) {
      throw new HackerOneError('h1.invalidAttachmentName', { name: f.fileName });
    }
    if (f.data.length === 0) throw new HackerOneError('h1.emptyAttachment', { name });
    if (f.data.length > MAX_ATTACHMENT_BYTES) {
      throw new HackerOneError('h1.attachmentTooLargeDetailed', {
        name,
        size: (f.data.length / 1_048_576).toFixed(1),
        max: MAX_ATTACHMENT_BYTES / 1_048_576,
      });
    }
  }
}

type H1FetchOpts = { baseUrl?: string; fetchFn?: typeof fetch; timeoutMs?: number };

function h1Headers(creds: HackerOneCredentials): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Basic ${Buffer.from(`${creds.username}:${creds.token}`).toString('base64')}`,
  };
}

function parseH1Json(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function throwForH1Error(res: { status: number }, data: unknown, action: 'intent' | 'upload' | 'import'): never {
  if (res.status === 401 || res.status === 403) {
    throw new HackerOneError('h1.badCredentials', undefined, res.status);
  }
  if (res.status === 404) {
    throw new HackerOneError('h1.notFound', { action }, 404);
  }
  if (res.status === 422) {
    const detail =
      (data as { errors?: { detail?: string }[] } | null)?.errors?.[0]?.detail ??
      (data as { message?: string } | null)?.message ??
      '';
    throw new HackerOneError('h1.rejected422', { action, detail: detail ? `: ${detail}` : '.' }, 422);
  }
  throw new HackerOneError('h1.httpError', { action, status: res.status }, res.status);
}

/**
 * Buat report intent (kendaraan upload lampiran). Program harus
 * mengaktifkan Report Assistant — bila tidak, HackerOne menolak di sini
 * dan pemanggil memutuskan fallback (kirim tanpa lampiran).
 */
export async function createReportIntent(
  creds: HackerOneCredentials,
  teamHandle: string,
  description: string,
  opts: H1FetchOpts = {},
): Promise<string> {
  const baseUrl = (opts.baseUrl ?? HACKERONE_API_BASE_URL).replace(/\/$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), opts.timeoutMs ?? 60_000);
  try {
    const res = await (opts.fetchFn ?? fetch)(`${baseUrl}/v1/hackers/report_intents`, {
      method: 'POST',
      headers: { ...h1Headers(creds), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: { type: 'report-intent', attributes: { team_handle: teamHandle.trim(), description } },
      }),
      signal: ctrl.signal,
    });
    const data = parseH1Json(await res.text());
    if (!res.ok) throwForH1Error(res, data, 'intent');
    const id = (data as { data?: { id?: string | number } } | null)?.data?.id;
    if (id === undefined || id === null || String(id).trim() === '') {
      throw new HackerOneError('h1.noIntentId');
    }
    return String(id);
  } catch (err) {
    if (err instanceof HackerOneError) throw err;
    throw new HackerOneError('h1.intentFailed', { detail: err instanceof Error ? err.message.slice(0, 200) : 'unknown' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Unggah lampiran ke intent (multipart `files[]`, satu request).
 * Mengembalikan id lampiran per file yang berhasil (urutan = urutan file).
 */
export async function uploadIntentAttachments(
  creds: HackerOneCredentials,
  intentId: string,
  files: AttachmentFile[],
  opts: H1FetchOpts = {},
): Promise<Array<{ id: string; fileName: string }>> {
  validateAttachmentFiles(files);
  const baseUrl = (opts.baseUrl ?? HACKERONE_API_BASE_URL).replace(/\/$/, '');
  const form = new FormData();
  for (const f of files) {
    form.append('files[]', new Blob([Uint8Array.from(f.data)], { type: f.contentType ?? 'application/octet-stream' }), f.fileName.trim());
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), opts.timeoutMs ?? 120_000);
  try {
    const res = await (opts.fetchFn ?? fetch)(`${baseUrl}/v1/hackers/report_intents/${encodeURIComponent(intentId)}/attachments`, {
      method: 'POST',
      headers: h1Headers(creds),
      body: form,
      signal: ctrl.signal,
    });
    const data = parseH1Json(await res.text());
    if (!res.ok) throwForH1Error(res, data, 'upload');
    const raw = (data as { data?: unknown } | null)?.data;
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const ids = items
      .map((it) => (it as { id?: string | number } | null)?.id)
      .filter((id) => id !== undefined && id !== null && String(id).trim() !== '')
      .map(String);
    if (ids.length === 0) throw new HackerOneError('h1.noAttachmentIds');
    return ids.map((id, i) => ({ id, fileName: files[i]?.fileName.trim() ?? `lampiran-${i + 1}` }));
  } catch (err) {
    if (err instanceof HackerOneError) throw err;
    const msg = err instanceof Error ? err.message : 'unknown';
    if (/timed out/i.test(msg)) throw new HackerOneError('h1.uploadTimeout', { seconds: 120 });
    throw new HackerOneError('h1.uploadFailed', { detail: msg.slice(0, 200) });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Kirim laporan beserta lampiran: intent → upload → create report
 * dengan attachment_ids. Bila pembuatan intent gagal, laporan tetap
 * dikirim tanpa lampiran (attachmentsSkipped: true) — kegagalan
 * lampiran tidak boleh menggagalkan laporan itu sendiri.
 */
export async function submitToHackerOneWithAttachments(
  creds: HackerOneCredentials,
  input: HackerOneReportInput,
  files: AttachmentFile[],
  opts: H1FetchOpts = {},
): Promise<HackerOneSubmitWithAttachmentsResult> {
  if (files.length === 0) {
    const base = await submitToHackerOne(creds, input, opts);
    return { ...base, attachmentIds: [], failedAttachments: [], attachmentsSkipped: false };
  }
  validateAttachmentFiles(files);
  let refs: Array<{ id: string; fileName: string }> = [];
  let skipped = false;
  let failed: AttachmentFailure[] = [];
  try {
    const intentId = await createReportIntent(creds, input.teamHandle, input.vulnerabilityInformation, opts);
    try {
      refs = await uploadIntentAttachments(creds, intentId, files, opts);
      if (refs.length < files.length) {
        failed = files.slice(refs.length).map((f) => ({ fileName: f.fileName.trim(), error: 'HackerOne tidak mengembalikan ID untuk file ini.' }));
      }
    } catch (err) {
      failed = files.map((f) => ({ fileName: f.fileName.trim(), error: err instanceof Error ? err.message : 'gagal mengunggah' }));
      refs = [];
    }
  } catch (err) {
    skipped = true;
    failed = files.map((f) => ({
      fileName: f.fileName.trim(),
      error: err instanceof Error ? err.message : 'gagal membuat report intent',
    }));
  }
  const base = await submitToHackerOne(creds, { ...input, attachmentRefs: refs }, opts);
  return { ...base, attachmentIds: refs.map((r) => r.id), failedAttachments: failed, attachmentsSkipped: skipped };
}

/**
 * IMPOR LAPORAN (Fase 22, docs resmi Hacker API v1 + verifikasi live
 * komunitas): GET /v1/hackers/me/reports — laporan yang Bos kirim
 * sendiri, paginasi JSON:API (page[number]/page[size], links.next).
 * Atribut per laporan: title, state, severity_rating, created_at,
 * triaged_at, closed_at; total_awarded_amount bila ada.
 * State resmi: new, triaged, needs-more-info, resolved,
 * not-applicable, informative, duplicate, spam.
 * Rate limit baca: 600 request/menit. Impor dibatasi 4 halaman × 25
 * (maks 100 laporan) per sekali tekan tombol.
 */
export const H1_REPORT_STATES = [
  'new',
  'triaged',
  'needs-more-info',
  'resolved',
  'not-applicable',
  'informative',
  'duplicate',
  'spam',
] as const;
export type HackerOneReportState = (typeof H1_REPORT_STATES)[number] | 'unknown';

export interface ImportedReport {
  id: string;
  title: string;
  state: HackerOneReportState;
  severityRating: HackerOneSeverity;
  teamHandle: string | null;
  createdAt: string;
  triagedAt: string | null;
  closedAt: string | null;
  /** Jumlah bounty bila API mengembalikannya. TIDAK ditampilkan di UI v1 — satuannya belum terverifikasi. */
  totalAwardedAmount: number | null;
  url: string;
}

export interface HackerOneReportsPage {
  reports: ImportedReport[];
  nextUrl: string | null;
}

export const IMPORT_PAGE_SIZE = 25;
export const MAX_IMPORT_PAGES = 4;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function parseImportedReport(item: unknown): ImportedReport | null {
  if (item === null || typeof item !== 'object') return null;
  const obj = item as Record<string, unknown>;
  const id = obj.id === undefined || obj.id === null ? '' : String(obj.id).trim();
  if (!id) return null;
  const attrs = (obj.attributes !== null && typeof obj.attributes === 'object' ? obj.attributes : {}) as Record<string, unknown>;
  const rels = (obj.relationships !== null && typeof obj.relationships === 'object' ? obj.relationships : {}) as Record<string, unknown>;
  const relHandle = (rel: unknown): string | null => {
    if (rel === null || typeof rel !== 'object') return null;
    const data = (rel as Record<string, unknown>).data;
    if (data === null || typeof data !== 'object') return null;
    const dataAttrs = (data as Record<string, unknown>).attributes;
    if (dataAttrs === null || typeof dataAttrs !== 'object') return null;
    return asString((dataAttrs as Record<string, unknown>).handle);
  };
  const rawState = asString(attrs.state);
  const state: HackerOneReportState =
    rawState && (H1_REPORT_STATES as readonly string[]).includes(rawState) ? (rawState as HackerOneReportState) : 'unknown';
  const rawSeverity = asString(attrs.severity_rating);
  const severityRating: HackerOneSeverity =
    rawSeverity && (['none', 'low', 'medium', 'high', 'critical'] as string[]).includes(rawSeverity)
      ? (rawSeverity as HackerOneSeverity)
      : 'none';
  const rawUrl = asString(attrs.url);
  return {
    id,
    title: asString(attrs.title) ?? '(tanpa judul)',
    state,
    severityRating,
    teamHandle: relHandle(rels.team) ?? relHandle(rels.program),
    createdAt: asString(attrs.created_at) ?? asString(attrs.submitted_at) ?? '',
    triagedAt: asString(attrs.triaged_at),
    closedAt: asString(attrs.closed_at),
    totalAwardedAmount: typeof attrs.total_awarded_amount === 'number' ? attrs.total_awarded_amount : null,
    url: rawUrl && rawUrl.startsWith('https://hackerone.com/') ? rawUrl : `https://hackerone.com/reports/${id}`,
  };
}

/** Parse satu halaman respons GET /v1/hackers/me/reports (murni, bisa diuji). */
export function parseMyReportsPage(json: unknown): HackerOneReportsPage {
  if (json === null || typeof json !== 'object') throw new HackerOneError('h1.invalidResponse');
  const obj = json as Record<string, unknown>;
  if (!Array.isArray(obj.data)) throw new HackerOneError('h1.invalidResponseList');
  const reports = obj.data.map(parseImportedReport).filter((r): r is ImportedReport => r !== null);
  const links = (obj.links !== null && typeof obj.links === 'object' ? obj.links : {}) as Record<string, unknown>;
  const nextUrl = typeof links.next === 'string' && links.next.trim() !== '' ? links.next.trim() : null;
  return { reports, nextUrl };
}

/** Validasi daftar laporan impor (untuk file simpanan). */
export function validateImportedReports(input: unknown): ImportedReport[] {
  if (!Array.isArray(input)) throw new HackerOneError('h1reports.invalid');
  if (input.length > IMPORT_PAGE_SIZE * MAX_IMPORT_PAGES) throw new HackerOneError('h1reports.tooMany', { max: IMPORT_PAGE_SIZE * MAX_IMPORT_PAGES });
  return input.map((item, i) => {
    const r = parseImportedReport(item);
    if (!r) throw new HackerOneError('h1reports.invalidEntry', { index: i + 1 });
    return r;
  });
}

/**
 * Ambil semua laporan Bos dari HackerOne (mengikuti links.next,
 * maks 4 halaman). Kredensial Basic yang sama seperti pengiriman.
 */
export async function listMyReports(
  creds: HackerOneCredentials,
  opts: { baseUrl?: string; fetchFn?: typeof fetch; timeoutMs?: number; pageSize?: number; maxPages?: number } = {},
): Promise<ImportedReport[]> {
  const baseUrl = (opts.baseUrl ?? HACKERONE_API_BASE_URL).replace(/\/$/, '');
  const pageSize = opts.pageSize ?? IMPORT_PAGE_SIZE;
  const maxPages = opts.maxPages ?? MAX_IMPORT_PAGES;
  let url: string | null = `${baseUrl}/v1/hackers/me/reports?page[number]=1&page[size]=${pageSize}`;
  const byId = new Map<string, ImportedReport>();
  let pages = 0;
  while (url && pages < maxPages) {
    pages += 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('timed out')), opts.timeoutMs ?? 30_000);
    try {
      const res = await (opts.fetchFn ?? fetch)(url, { method: 'GET', headers: h1Headers(creds), signal: ctrl.signal });
      const data = parseH1Json(await res.text());
      if (!res.ok) throwForH1Error(res, data, 'import');
      const page = parseMyReportsPage(data);
      for (const r of page.reports) {
        if (!byId.has(r.id)) byId.set(r.id, r);
      }
      url = page.nextUrl;
    } catch (err) {
      if (err instanceof HackerOneError) throw err;
      const msg = err instanceof Error ? err.message : 'unknown';
      if (/timed out/i.test(msg)) throw new HackerOneError('h1.timeout', { seconds: 30 });
      throw new HackerOneError('h1.unreachable', { detail: msg.slice(0, 200) });
    } finally {
      clearTimeout(timer);
    }
  }
  return [...byId.values()].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}
