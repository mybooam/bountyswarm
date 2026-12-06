/**
 * ApprovalStore — token persetujuan sekali pakai (MAIN PROCESS ONLY).
 *
 * Alur: Bos menyetujui di UI → main menerbitkan token yang TERIKAT pada
 * (tool, target, args persis) dan berlaku 10 menit → Executor menyertakan
 * token itu saat memanggil tool lewat MCP → server memverifikasi token
 * SEBELUM menjalankan apa pun, lalu menandai token terpakai.
 *
 * Token yang dicuri tidak berguna untuk tool/target/args lain, tidak bisa
 * dipakai dua kali, dan kedaluwarsa sendiri. Token TIDAK PERNAH ditulis
 * ke audit log.
 */
import { randomBytes, createHash } from 'node:crypto';

interface Grant {
  tool: string;
  target: string;
  argsHash: string;
  expiresAt: number;
  used: boolean;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export class ApprovalStore {
  private readonly grants = new Map<string, Grant>();

  issue(tool: string, target: string, args: Record<string, unknown>, ttlMs = 10 * 60 * 1000): string {
    const token = randomBytes(32).toString('hex');
    this.grants.set(token, {
      tool,
      target,
      argsHash: createHash('sha256').update(stableStringify(args)).digest('hex'),
      expiresAt: Date.now() + ttlMs,
      used: false,
    });
    this.prune();
    return token;
  }

  /** Verifikasi + tandai terpakai. Sekali verify berhasil, token mati. */
  verify(token: string, tool: string, target: string, args: Record<string, unknown>): boolean {
    const grant = this.grants.get(token);
    if (!grant || grant.used) return false;
    if (Date.now() > grant.expiresAt) {
      this.grants.delete(token);
      return false;
    }
    if (grant.tool !== tool || grant.target !== target) return false;
    const hash = createHash('sha256').update(stableStringify(args)).digest('hex');
    if (hash !== grant.argsHash) return false;
    grant.used = true;
    return true;
  }

  private prune(): void {
    const now = Date.now();
    for (const [token, grant] of this.grants) {
      if (grant.used || now > grant.expiresAt) this.grants.delete(token);
    }
  }
}
