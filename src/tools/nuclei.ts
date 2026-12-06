/**
 * Nuclei — modul PURE (validasi + argumen + parsing). Tidak menjalankan
 * apa pun; runner-nya di electron/mcp/nuclei.ts (main process saja).
 *
 * Keamanan: target harus URL http(s) dengan host yang lolos
 * `isAllowedTarget`; template hanya dari allowlist karakter + dilarang
 * `..` (tidak ada path traversal); severity hanya dari enum. Nuclei
 * dijalankan dengan `-jsonl -silent -no-color -duc` — tanpa update
 * otomatis, tanpa template download saat scan.
 */
import { isAllowedTarget } from '../security/validate';
import { CodedError } from '../i18n/errors';

export interface NucleiArgs {
  targetUrl: string;
  /** Template Nuclei: ID bawaan (mis. http/technologies) atau path .yaml/.yml absolut. */
  templates: string;
  severity?: string;
}

export const DEFAULT_NUCLEI_TEMPLATES = 'http/technologies';
export const MAX_NUCLEI_FINDINGS = 100;

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info', 'unknown'] as const;

export interface NucleiFinding {
  templateId: string;
  name: string;
  severity: string;
  matchedAt: string;
  host: string;
  description?: string;
}

export function validateNucleiArgs(input: unknown): NucleiArgs {
  const { targetUrl, templates, severity } =
    (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (typeof targetUrl !== 'string') throw new CodedError('nuclei.targetNotString');
  let url: URL;
  try {
    url = new URL(targetUrl.trim());
  } catch {
    throw new CodedError('nuclei.invalidUrl');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CodedError('nuclei.httpOnly');
  }
  if (url.username || url.password) throw new CodedError('nuclei.urlHasCredentials');
  if (!isAllowedTarget(url.hostname)) {
    throw new CodedError('nuclei.hostNotAllowed', { host: url.hostname });
  }
  const tpl = typeof templates === 'string' && templates.trim() ? templates.trim() : DEFAULT_NUCLEI_TEMPLATES;
  if (tpl.length > 500) throw new CodedError('nuclei.templatesTooLong');
  if (tpl.includes('..')) throw new CodedError('nuclei.noDotDot');
  // Allowlist karakter: ID template (http/technologies, a,b) + path
  // absolut Unix (/tmp/x.yaml) + path absolut Windows (C:\..., spasi
  // dan (x86) di nama folder). Runner memakai execFile TANPA shell,
  // jadi nilai -t adalah satu argv utuh — ; & | $ ` " ' < > * ? #
  // tetap ditolak; traversal '..' dicegah di atas.
  if (!/^[A-Za-z0-9/_,.\-:\\() ]+$/.test(tpl)) {
    throw new CodedError('nuclei.invalidTemplateChars');
  }
  let sev: string | undefined;
  if (typeof severity === 'string' && severity.trim()) {
    const parts = severity.split(',').map((s) => s.trim().toLowerCase());
    for (const p of parts) {
      if (!(SEVERITIES as readonly string[]).includes(p)) {
        throw new CodedError('nuclei.unknownSeverity', { severity: p });
      }
    }
    sev = parts.join(',');
  }
  return { targetUrl: url.toString(), templates: tpl, ...(sev ? { severity: sev } : {}) };
}

export function defaultNucleiArgs(targetUrl: string, templates?: string): NucleiArgs {
  return validateNucleiArgs({ targetUrl, templates });
}

/** Flag Nuclei dari allowlist — tidak ada input bebas dari LLM/renderer. */
export function buildNucleiArgs(args: NucleiArgs): string[] {
  const out = ['-u', args.targetUrl, '-t', args.templates, '-jsonl', '-silent', '-no-color', '-duc'];
  if (args.severity) out.push('-severity', args.severity);
  return out;
}

/** Parse output JSONL Nuclei (satu objek JSON per baris). */
export function parseNucleiJsonl(raw: string): NucleiFinding[] {
  const findings: NucleiFinding[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const info = (obj.info !== null && typeof obj.info === 'object' ? obj.info : {}) as Record<string, unknown>;
      const templateId = typeof obj['template-id'] === 'string' ? obj['template-id'] : '';
      const name = typeof info.name === 'string' ? info.name : templateId;
      const severity = typeof info.severity === 'string' ? info.severity.toLowerCase() : 'info';
      const matchedAt = typeof obj['matched-at'] === 'string' ? obj['matched-at'] : '';
      const host = typeof obj.host === 'string' ? obj.host : '';
      if (!templateId || !matchedAt) continue;
      findings.push({
        templateId,
        name,
        severity: (SEVERITIES as readonly string[]).includes(severity) ? severity : 'info',
        matchedAt,
        host,
        description: typeof info.description === 'string' ? info.description.slice(0, 500) : undefined,
      });
      if (findings.length >= MAX_NUCLEI_FINDINGS) break;
    } catch {
      continue; // baris bukan JSON (log) dilewati
    }
  }
  return findings;
}
