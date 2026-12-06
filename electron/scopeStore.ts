/**
 * Penyimpanan file scope program — MAIN PROCESS ONLY.
 *
 * File: <userData>/scope.json, mode 0o600 (hanya pemilik yang bisa baca).
 * Isi divalidasi `validateScopeFile` setiap kali dibaca/disimpan;
 * file rusak → file kosong (bukan crash) + audit di pemanggil.
 */
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { validateScopeFile, type ScopeFile } from '../src/scope/scope';
import { CodedError } from '../src/i18n/errors';

export const EMPTY_SCOPE: ScopeFile = { programs: [] };

export function scopeFilePath(userDataPath: string): string {
  return join(userDataPath, 'scope.json');
}

export async function loadScope(userDataPath: string): Promise<ScopeFile> {
  try {
    const raw = await readFile(scopeFilePath(userDataPath), 'utf-8');
    return validateScopeFile(JSON.parse(raw) as unknown);
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT') return { ...EMPTY_SCOPE, programs: [] };
    if (err instanceof CodedError) throw err;
    throw new CodedError('scope.unreadable', { detail: e.message });
  }
}

export async function saveScope(userDataPath: string, input: unknown): Promise<ScopeFile> {
  const scope = validateScopeFile(input);
  await mkdir(userDataPath, { recursive: true });
  const path = scopeFilePath(userDataPath);
  await writeFile(path, JSON.stringify(scope, null, 2) + '\n', { mode: 0o600 });
  await chmod(path, 0o600).catch(() => undefined);
  return scope;
}
