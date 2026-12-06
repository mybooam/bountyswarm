/**
 * SQLMap — modul PURE (validasi + argumen + parsing). Tidak menjalankan
 * apa pun; runner-nya di electron/mcp/sqlmap.ts (main process saja).
 *
 * Fase 5: hanya parameter GET (URL dengan query string). Level/risk
 * dikunci ke 1 (paling ringan), `--batch` (tanpa prompt interaktif),
 * satu thread, timeout per-request 10 detik. Tidak ada `--os-shell`,
 * `--sql-shell`, `--dump`, atau flag destruktif lainnya.
 */
import { isAllowedTarget } from '../security/validate';
import { CodedError } from '../i18n/errors';

export interface SqlmapArgs {
  targetUrl: string;
}

export interface SqlmapFinding {
  parameter: string;
  type: string;
  title: string;
}

export interface SqlmapResultData {
  vulnerable: boolean;
  findings: SqlmapFinding[];
}

export const MAX_SQLMAP_FINDINGS = 20;

export function validateSqlmapArgs(input: unknown): SqlmapArgs {
  const { targetUrl } =
    (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (typeof targetUrl !== 'string') throw new CodedError('sqlmap.targetNotString');
  let url: URL;
  try {
    url = new URL(targetUrl.trim());
  } catch {
    throw new CodedError('sqlmap.invalidUrl');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CodedError('sqlmap.httpOnly');
  }
  if (url.username || url.password) throw new CodedError('sqlmap.urlHasCredentials');
  if (!isAllowedTarget(url.hostname)) {
    throw new CodedError('sqlmap.hostNotAllowed', { host: url.hostname });
  }
  if (!url.search || !/[?&][^=&]+=[^&]*/.test(url.search)) {
    throw new CodedError('sqlmap.needsParam');
  }
  return { targetUrl: url.toString() };
}

export function defaultSqlmapArgs(targetUrl: string): SqlmapArgs {
  return validateSqlmapArgs({ targetUrl });
}

/** Flag SQLMap dari allowlist. `outputDir` dibuat per-run oleh runner. */
export function buildSqlmapArgs(args: SqlmapArgs, outputDir: string): string[] {
  return [
    '-u', args.targetUrl,
    '--batch',
    '--level=1',
    '--risk=1',
    '--threads=1',
    '--timeout=10',
    '--retries=1',
    '--flush-session',
    '--output-dir', outputDir,
  ];
}

/** Parse output stdout SQLMap: blok "Parameter: x (GET)" + "Type:" + "Title:". */
export function parseSqlmapOutput(raw: string): SqlmapResultData {
  const findings: SqlmapFinding[] = [];
  const lines = raw.split('\n');
  let current: SqlmapFinding | null = null;
  const flush = () => {
    if (current && current.type && current.title) findings.push(current);
    current = null;
  };
  for (const line of lines) {
    const pm = line.match(/^Parameter:\s*(\S+)\s*\((GET|POST|Cookie|User-Agent|Referer)\)/);
    if (pm) {
      flush();
      current = { parameter: `${pm[1]} (${pm[2]})`, type: '', title: '' };
      continue;
    }
    if (!current) continue;
    const tm = line.match(/^\s*Type:\s*(.+?)\s*$/);
    if (tm) current.type = tm[1].trim();
    const ti = line.match(/^\s*Title:\s*(.+?)\s*$/);
    if (ti) current.title = ti[1].trim();
    if (findings.length >= MAX_SQLMAP_FINDINGS) break;
  }
  flush();
  const vulnerable =
    findings.length > 0 || /is vulnerable/i.test(raw) || /is .* injectable/i.test(raw);
  return { vulnerable, findings: findings.slice(0, MAX_SQLMAP_FINDINGS) };
}

export function sqlmapNotInjectable(raw: string): boolean {
  return /do not appear to be injectable/i.test(raw) || /all tested parameters/i.test(raw);
}
