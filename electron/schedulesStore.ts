/**
 * Penyimpanan jadwal scan berkala — MAIN PROCESS ONLY.
 * File: <userData>/schedules.json (mode 0600). Hanya import fs + modul
 * jadwal murni — tanpa Electron — supaya bisa diuji Vitest.
 */
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateScheduleList, type Schedule } from '../src/schedules/schedules';
import { CodedError } from '../src/i18n/errors';

export function schedulesPath(userDataPath: string): string {
  return join(userDataPath, 'schedules.json');
}

export async function loadSchedules(userDataPath: string): Promise<Schedule[]> {
  let raw: string;
  try {
    raw = await readFile(schedulesPath(userDataPath), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CodedError('schedules.invalidJson');
  }
  return validateScheduleList(parsed);
}

export async function saveSchedules(userDataPath: string, schedules: Schedule[]): Promise<Schedule[]> {
  const valid = validateScheduleList({ schedules });
  const path = schedulesPath(userDataPath);
  await writeFile(path, JSON.stringify({ schedules: valid }, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
  return valid;
}
