/**
 * Runner Nuclei — MAIN PROCESS ONLY. Dijalankan HANYA oleh MCP server,
 * dan MCP server hanya memanggilnya setelah token persetujuan terverifikasi.
 *
 *  - `execFile` TANPA shell — argumen dari allowlist (`buildNucleiArgs`).
 *  - Timeout 180 detik, output JSONL di-parse jadi temuan terstruktur.
 *  - ENOENT diterjemahkan jadi instruksi pemasangan.
 */
import { createExec, type ExecFn } from './exec';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  buildNucleiArgs,
  parseNucleiJsonl,
  validateNucleiArgs,
  type NucleiArgs,
  type NucleiFinding,
} from '../../src/tools/nuclei';
import { CodedError, type ErrorCode, type ErrorParams } from '../../src/i18n/errors';

export class NucleiError extends CodedError {
  constructor(code: ErrorCode, params?: ErrorParams) {
    super(code, params);
    this.name = 'NucleiError';
  }
}

export interface NucleiResult {
  tool: 'run_nuclei';
  target: string;
  findings: NucleiFinding[];
  rawOutput: string;
  durationMs: number;
}

export function resolveNucleiBinary(): string {
  return process.env.NUCLEI_BINARY?.trim() || 'nuclei';
}

/**
 * Direktori template Nuclei bawaan. Bisa ditimpa env NUCLEI_TEMPLATES_DIR
 * (berguna untuk pengujian). Default: <repo>/templates/nuclei — dari
 * dist-electron/electron/mcp naik tiga tingkat ke root repo.
 */
export function resolveBundledTemplatesDir(): string {
  return process.env.NUCLEI_TEMPLATES_DIR?.trim() || join(__dirname, '../../../templates/nuclei');
}

/** Direktori konfigurasi Nuclei (tempat .templates-config.json tinggal). */
export function nucleiConfigDir(): string {
  if (process.platform === 'win32') return join(homedir(), 'AppData', 'Roaming', 'nuclei');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'nuclei');
  return join(homedir(), '.config', 'nuclei');
}

/**
 * Direktori template RESMI (hasil `nuclei -update-templates`).
 * Lokasi resminya tercatat di `.templates-config.json` (kunci
 * `nuclei-templates-directory`, default `~/nuclei-templates`) — BUKAN
 * `~/.config/nuclei/templates`. Bisa ditimpa env
 * NUCLEI_OFFICIAL_TEMPLATES_DIR (pengujian).
 */
export function resolveOfficialTemplatesDir(): string {
  const override = process.env.NUCLEI_OFFICIAL_TEMPLATES_DIR?.trim();
  if (override) return override;
  try {
    const cfg = JSON.parse(readFileSync(join(nucleiConfigDir(), '.templates-config.json'), 'utf-8')) as Record<string, unknown>;
    const dir = typeof cfg['nuclei-templates-directory'] === 'string' ? cfg['nuclei-templates-directory'] : '';
    if (dir) return dir;
  } catch {
    // belum ada config — pakai default
  }
  return join(homedir(), 'nuclei-templates');
}

/** Versi template resmi yang tercatat (mis. "v10.5.4"), atau null. */
export function officialTemplatesVersion(): string | null {
  try {
    const cfg = JSON.parse(readFileSync(join(nucleiConfigDir(), '.templates-config.json'), 'utf-8')) as Record<string, unknown>;
    return typeof cfg['nuclei-templates-version'] === 'string' ? cfg['nuclei-templates-version'] : null;
  } catch {
    return null;
  }
}

/**
 * Petakan argumen `-t` ke template yang tersedia, urutan prioritas:
 *  1. Template resmi — file `<official>/<id>.yaml` atau DIREKTORI
 *     `<official>/<id>` (mis. `http/technologies` = 806 template
 *     tech-detect resmi). Direktori didahulukan karena lebih kaya.
 *  2. Template bawaan — file `<bundled>/<id>.yaml`.
 *  3. Diteruskan apa adanya (path absolut / file .yaml / ID yang
 *     tidak dikenal — Nuclei akan mencarinya di direktorinya sendiri).
 */
export function resolveTemplateArg(
  templates: string,
  dirs: { official?: string; bundled?: string } = {},
): string {
  const officialDir = dirs.official ?? resolveOfficialTemplatesDir();
  const bundledDir = dirs.bundled ?? resolveBundledTemplatesDir();
  return templates
    .split(',')
    .map((entry) => {
      const e = entry.trim();
      if (!e || e.endsWith('.yaml') || e.endsWith('.yml') || e.startsWith('/')) return e;
      const officialPath = join(officialDir, e);
      if (existsSync(officialPath)) return officialPath;
      const officialFile = `${officialPath}.yaml`;
      if (existsSync(officialFile)) return officialFile;
      const bundledFile = join(bundledDir, `${e}.yaml`);
      return existsSync(bundledFile) ? bundledFile : e;
    })
    .join(',');
}

/** Hitung file template (.yaml/.yml) di bawah direktori, rekursif (dibatasi). */
export async function countTemplates(dir: string, limit = 100_000): Promise<{ count: number; newestMtimeMs: number | null }> {
  let count = 0;
  let newest: number | null = null;
  async function walk(d: string): Promise<void> {
    if (count >= limit) return;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= limit) return;
      const full = join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && (entry.name.endsWith('.yaml') || entry.name.endsWith('.yml'))) {
        count += 1;
        const mtime = await stat(full)
          .then((s) => s.mtimeMs)
          .catch(() => null);
        if (mtime !== null && (newest === null || mtime > newest)) newest = mtime;
      }
    }
  }
  await walk(dir);
  return { count, newestMtimeMs: newest };
}

export interface TemplatesStatus {
  bundledDir: string;
  bundledCount: number;
  officialDir: string;
  officialCount: number;
  officialVersion: string | null;
  officialUpdatedAt: number | null;
  nucleiAvailable: boolean;
}

/** Status template untuk UI Pengaturan: bawaan vs resmi. */
export async function getTemplatesStatus(): Promise<TemplatesStatus> {
  const bundledDir = resolveBundledTemplatesDir();
  const officialDir = resolveOfficialTemplatesDir();
  const [bundled, official] = await Promise.all([countTemplates(bundledDir), countTemplates(officialDir)]);
  return {
    bundledDir,
    bundledCount: bundled.count,
    officialDir,
    officialCount: official.count,
    officialVersion: officialTemplatesVersion(),
    officialUpdatedAt: official.newestMtimeMs,
    nucleiAvailable: true,
  };
}

/**
 * Unduh/perbarui template resmi (`nuclei -update-templates`).
 * Bukan aksi ofensif — hanya unduhan dari GitHub ke direktori template
 * resmi. Timeout 10 menit; output dipotong ke 2000 karakter terakhir.
 */
export async function updateOfficialTemplates(execFn: ExecFn = defaultExec): Promise<{ ok: boolean; output: string }> {
  const { stdout, stderr } = await execFn(resolveNucleiBinary(), ['-update-templates', '-silent', '-no-color'], {
    timeout: 600_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${stdout}\n${stderr}`.trim().slice(-2000);
  return { ok: true, output };
}

const defaultExec: ExecFn = createExec({
  notFound: () => new NucleiError('tool.nucleiNotInstalled'),
  timedOut: () => new NucleiError('tool.nucleiTimeout'),
  failed: (detail) => new NucleiError('tool.nucleiFailed', { detail }),
});

export async function runNuclei(input: unknown, execFn: ExecFn = defaultExec): Promise<NucleiResult> {
  const args: NucleiArgs = validateNucleiArgs(input);
  const started = Date.now();
  const { stdout } = await execFn(resolveNucleiBinary(), buildNucleiArgs({ ...args, templates: resolveTemplateArg(args.templates) }), { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  return {
    tool: 'run_nuclei',
    target: args.targetUrl,
    findings: parseNucleiJsonl(stdout),
    rawOutput: stdout.slice(0, 8000),
    durationMs: Date.now() - started,
  };
}
