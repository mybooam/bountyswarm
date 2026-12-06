/**
 * Laporan HackerOne yang diimpor — MAIN ONLY (fs saja, tanpa import
 * Electron supaya bisa diuji unit). File: <userData>/hackerone-reports.json,
 * mode 0o600. Isi: kapan terakhir diimpor + daftar laporan (maks 100).
 */
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { validateImportedReports, type ImportedReport } from './integrations/hackerone';
import { CodedError } from '../src/i18n/errors';

export interface HackerOneReportsFile {
  importedAt: number | null;
  reports: ImportedReport[];
}

export const HACKERONE_REPORTS_FILENAME = 'hackerone-reports.json';

export function hackeroneReportsPath(userDataPath: string): string {
  return join(userDataPath, HACKERONE_REPORTS_FILENAME);
}

export async function loadHackerOneReports(userDataPath: string): Promise<HackerOneReportsFile> {
  let raw: string;
  try {
    raw = await readFile(hackeroneReportsPath(userDataPath), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { importedAt: null, reports: [] };
    throw new CodedError('h1reports.unreadable', { detail: (err as Error).message });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new CodedError('h1reports.invalidJson');
  }
  const obj = (parsed !== null && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  return {
    importedAt: typeof obj.importedAt === 'number' ? obj.importedAt : null,
    reports: validateImportedReports(obj.reports ?? []),
  };
}

export async function saveHackerOneReports(userDataPath: string, input: unknown): Promise<HackerOneReportsFile> {
  const obj = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const file: HackerOneReportsFile = {
    importedAt: typeof obj.importedAt === 'number' ? obj.importedAt : Date.now(),
    reports: validateImportedReports(obj.reports ?? []),
  };
  await mkdir(userDataPath, { recursive: true });
  const path = hackeroneReportsPath(userDataPath);
  await writeFile(path, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
  return file;
}
