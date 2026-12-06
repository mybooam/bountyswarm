/**
 * Eksekusi tool eksternal — MAIN PROCESS ONLY.
 *
 * Menggunakan `spawn` (bukan `execFile`) karena dua alasan:
 *  - stdin ditutup eksplisit (`stdio[0] = 'ignore'` = /dev/null). Nuclei
 *    v3.11.1 menunggu stdin terbuka selamanya setelah scan selesai (ia
 *    membaca target dari stdin bila tersedia); dengan stdin terbuka,
 *    setiap run nuclei mencapai timeout 180 detik walau scan-nya sendiri
 *    selesai dalam milidetik. `execFile` tidak menyediakan cara menutup
 *    stdin lewat tipenya (`input`/`stdio` bukan bagian ExecFileOptions).
 *  - timeout + batas output diimplementasikan sendiri (timer + kill),
 *    dengan perilaku yang sama seperti `execFile` sebelumnya: exit
 *    non-nol yang tetap menulis stdout diteruskan apa adanya.
 */
import { spawn } from 'node:child_process';

export type ExecFn = (
  file: string,
  args: string[],
  opts: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

export interface ExecErrors {
  /** Dipanggil saat biner tidak ditemukan (ENOENT) — berisi instruksi pasang. */
  notFound: () => Error;
  /** Dipanggil saat timeout tercapai. */
  timedOut: () => Error;
  /** Dipanggil saat exit non-nol tanpa stdout. */
  failed: (detail: string) => Error;
}

export function createExec(errors: ExecErrors): ExecFn {
  return (file, args, opts) =>
    new Promise((resolve, reject) => {
      const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '';
      let stderr = '';
      let size = 0;
      let done = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(errors.timedOut());
      }, opts.timeout);
      const finish = (err: Error | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve({ stdout, stderr });
      };
      const collect = (chunk: Buffer, isErr: boolean) => {
        size += chunk.length;
        if (size > opts.maxBuffer) {
          child.kill('SIGKILL');
          finish(new Error('Output tool melebihi batas maksimum.'));
          return;
        }
        if (isErr) stderr += chunk.toString('utf-8');
        else stdout += chunk.toString('utf-8');
      };
      child.stdout?.on('data', (c: Buffer) => collect(c, false));
      child.stderr?.on('data', (c: Buffer) => collect(c, true));
      child.on('error', (e) => {
        const err = e as NodeJS.ErrnoException;
        if (err.code === 'ENOENT') finish(errors.notFound());
        else finish(e);
      });
      child.on('close', (code) => {
        if (done) return;
        if (code === 0 || stdout.trim()) finish(null);
        else finish(errors.failed((stderr || `exit code ${String(code)}`).trim().slice(0, 300)));
      });
    });
}
