/**
 * Penyimpanan riwayat scan — MAIN ONLY (fs saja, tanpa import Electron
 * supaya bisa diuji unit + dipakai verify script).
 * File: <userData>/scans.json, mode 0600, maks 100 entri (terlama dibuang).
 */
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_HISTORY_RECORDS, MAX_REPORT_CHARS, type ScanRecord } from '../src/history/scanHistory';
import { CodedError } from '../src/i18n/errors';

export const SCAN_HISTORY_FILENAME = 'scans.json';

export function scanHistoryPath(userDataPath: string): string {
  return join(userDataPath, SCAN_HISTORY_FILENAME);
}

export async function loadHistory(userDataPath: string): Promise<ScanRecord[]> {
  let raw: string;
  try {
    raw = await readFile(scanHistoryPath(userDataPath), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new CodedError('history.unreadable', { detail: (err as Error).message });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new CodedError('history.invalidJson');
  }
  if (!Array.isArray(parsed)) throw new CodedError('history.notArray');
  return parsed as ScanRecord[];
}

async function writeHistory(userDataPath: string, records: ScanRecord[]): Promise<void> {
  await mkdir(userDataPath, { recursive: true });
  const path = scanHistoryPath(userDataPath);
  await writeFile(path, JSON.stringify(records, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
}

/** Tambah satu entri (terbaru di depan); entri terlama dibuang bila > 100. */
export async function appendScan(userDataPath: string, record: ScanRecord): Promise<ScanRecord[]> {
  const trimmed: ScanRecord = {
    ...record,
    reportMarkdown: record.reportMarkdown.slice(0, MAX_REPORT_CHARS),
  };
  const records = await loadHistory(userDataPath);
  records.unshift(trimmed);
  const kept = records.slice(0, MAX_HISTORY_RECORDS);
  await writeHistory(userDataPath, kept);
  return kept;
}

/** Ganti seluruh riwayat dengan daftar yang sudah divalidasi (dipakai pulihkan cadangan). */
export async function saveHistory(userDataPath: string, records: ScanRecord[]): Promise<ScanRecord[]> {
  const kept = records
    .map((r) => ({ ...r, reportMarkdown: r.reportMarkdown.slice(0, MAX_REPORT_CHARS) }))
    .slice(0, MAX_HISTORY_RECORDS);
  await writeHistory(userDataPath, kept);
  return kept;
}

export async function deleteScan(userDataPath: string, id: string): Promise<ScanRecord[]> {
  const records = await loadHistory(userDataPath);
  const kept = records.filter((r) => r.id !== id);
  await writeHistory(userDataPath, kept);
  return kept;
}
