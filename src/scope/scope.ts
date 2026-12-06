/**
 * Scope program — modul PURE (tanpa Electron/fs).
 *
 * Prinsip: BountySwarm hanya menyerang target yang Bos punya izinnya.
 * - Localhost + IP privat SELALU diizinkan (pengujian lokal, tidak butuh
 *   program) — perilaku Fase 1–5 tidak berubah.
 * - Domain publik HANYA diizinkan bila tercantum di salah satu program
 *   scope, dan tool-nya diizinkan program itu.
 * - Enforcement ada di main process (bukan di modul ini): modul ini
 *   hanya menjawab "program mana yang mengizinkan host+tool ini".
 */
import { isAllowedTarget } from '../security/validate';
import { CodedError } from '../i18n/errors';

export const SCOPE_TOOLS = ['nmap', 'nuclei', 'sqlmap'] as const;
export type ScopeTool = (typeof SCOPE_TOOLS)[number];

export interface ProgramScope {
  /** Handle program, mis. "contoh-program" (dipakai juga untuk HackerOne team_handle). */
  handle: string;
  /** Domain yang diizinkan: "example.com" atau "*.example.com" (semua subdomain). */
  domains: string[];
  /** Tool yang boleh dipakai untuk program ini. */
  tools: ScopeTool[];
  notes?: string;
}

export interface ScopeFile {
  programs: ProgramScope[];
}

export const MAX_PROGRAMS = 50;
const HANDLE_RE = /^[a-z0-9][a-z0-9\-_]{1,63}$/;
const DOMAIN_RE = /^(\*\.)?[a-z0-9][a-z0-9\-]*(\.[a-z0-9][a-z0-9\-]*)+$/;

/** Localhost + IP privat: selalu dalam scope (pengujian lokal). */
export function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return (
    h === 'localhost' ||
    h.startsWith('127.') ||
    h.startsWith('192.168.') ||
    h.startsWith('10.') ||
    is172Private(h) ||
    h === '::1' ||
    h === '[::1]'
  );
}

/** 172.16.0.0/12 — oktet kedua 16–31. */
function is172Private(host: string): boolean {
  if (!host.startsWith('172.')) return false;
  const second = Number(host.split('.')[1]);
  return Number.isInteger(second) && second >= 16 && second <= 31;
}

/** Apakah `host` cocok dengan satu entri domain (mendukung "*.example.com"). */
export function domainMatches(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  if (!p || !h) return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // ".example.com"
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return h === p;
}

/** Program pertama (urut file) yang mengizinkan host+tool ini, atau null. */
export function matchScope(programs: ProgramScope[], host: string, tool: ScopeTool): ProgramScope | null {
  const h = host.trim().toLowerCase();
  if (!h) return null;
  if (isLocalHost(h)) return null; // lokal tidak butuh program — tandai khusus di pemanggil
  for (const program of programs) {
    if (!program.tools.includes(tool)) continue;
    if (program.domains.some((d) => domainMatches(d, h))) return program;
  }
  return null;
}

/**
 * Hasil pemeriksaan scope untuk satu (host, tool):
 * - 'local': localhost/IP privat — selalu diizinkan.
 * - 'program': diizinkan oleh program (handle-nya dikembalikan).
 * - 'denied': di luar scope — tool TIDAK boleh jalan.
 */
export type ScopeCheck =
  | { allowed: true; kind: 'local' }
  | { allowed: true; kind: 'program'; program: ProgramScope }
  | { allowed: false; kind: 'denied' };

export function checkScope(programs: ProgramScope[], host: string, tool: ScopeTool): ScopeCheck {
  const h = host.trim().toLowerCase();
  if (isLocalHost(h)) return { allowed: true, kind: 'local' };
  const program = matchScope(programs, h, tool);
  if (program) return { allowed: true, kind: 'program', program };
  return { allowed: false, kind: 'denied' };
}

/** Validasi file scope utuh (dari renderer / dari disk). */
export function validateScopeFile(input: unknown): ScopeFile {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new CodedError('scope.invalidFile');
  }
  const raw = (input as Record<string, unknown>).programs;
  if (!Array.isArray(raw)) throw new CodedError('scope.programsNotArray');
  if (raw.length > MAX_PROGRAMS) throw new CodedError('scope.tooManyPrograms', { max: MAX_PROGRAMS });
  const seen = new Set<string>();
  const programs: ProgramScope[] = raw.map((item, i) => {
    const p = (item !== null && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const handle = typeof p.handle === 'string' ? p.handle.trim().toLowerCase() : '';
    if (!HANDLE_RE.test(handle)) {
      throw new CodedError('scope.invalidHandle', { index: i + 1 });
    }
    if (seen.has(handle)) throw new CodedError('scope.duplicateHandle', { handle });
    seen.add(handle);
    if (!Array.isArray(p.domains) || p.domains.length === 0 || p.domains.length > 100) {
      throw new CodedError('scope.invalidDomains', { handle });
    }
    const domains = p.domains.map((d) => {
      if (typeof d !== 'string' || !DOMAIN_RE.test(d.trim().toLowerCase())) {
        throw new CodedError('scope.invalidDomain', { handle, domain: String(d) });
      }
      return d.trim().toLowerCase();
    });
    if (!Array.isArray(p.tools) || p.tools.length === 0) {
      throw new CodedError('scope.emptyTools', { handle });
    }
    const tools = p.tools.map((t) => {
      if (typeof t !== 'string' || !(SCOPE_TOOLS as readonly string[]).includes(t)) {
        throw new CodedError('scope.unknownTool', { handle, tool: String(t) });
      }
      return t as ScopeTool;
    });
    const notes = typeof p.notes === 'string' ? p.notes.trim().slice(0, 500) : undefined;
    return { handle, domains: [...new Set(domains)], tools: [...new Set(tools)], ...(notes ? { notes } : {}) };
  });
  return { programs };
}

/** Ambil host dari target langkah (host mentah nmap, atau URL nuclei/sqlmap). */
export function hostOfTarget(target: string): string {
  const t = target.trim();
  try {
    const u = new URL(t);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname;
  } catch {
    // bukan URL — anggap host mentah
  }
  return t.toLowerCase();
}

/** Apakah target lolos `isAllowedTarget` DAN scope (dipakai main sebelum tool jalan). */
export function isTargetInScope(programs: ProgramScope[], target: string, tool: ScopeTool): ScopeCheck {
  const host = hostOfTarget(target);
  if (!isAllowedTarget(host)) return { allowed: false, kind: 'denied' };
  return checkScope(programs, host, tool);
}
