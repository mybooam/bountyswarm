/**
 * Riwayat scan — modul murni (tanpa Electron/fs) supaya bisa diuji unit.
 * Satu ScanRecord = satu full-scan yang selesai (Executor → Analyst → Reporter).
 * Raw output tool TIDAK disimpan di riwayat (hanya ringkasan + temuan) agar
 * file riwayat tetap kecil; detail mentah ada di audit log.
 */
import type { Confidence, Severity } from '../agents/crew';

export interface ScanFinding {
  title: string;
  severity: Severity;
  confidence: Confidence;
}

export interface ScanStepSummary {
  stepId: string;
  tool: string;
  target: string;
  status: 'ok' | 'error' | 'denied';
}

export interface ScanRecord {
  id: string;
  createdAt: number;
  /** Target utama scan (mis. host/domain dari langkah pertama). */
  target: string;
  /** Handle program scope, atau null bila scan lokal. */
  program: string | null;
  /** ID jadwal yang memicu scan ini, atau null bila manual. */
  scheduleId?: string | null;
  /** 'llm' | 'template-fallback' — sumber rencana yang dipakai. */
  source: string;
  steps: ScanStepSummary[];
  findings: ScanFinding[];
  discarded: Array<{ title: string; reason: string }>;
  /** Markdown draf laporan (dipotong bila terlalu panjang). */
  reportMarkdown: string;
}

export const MAX_HISTORY_RECORDS = 100;
export const MAX_REPORT_CHARS = 20_000;

/** Ringkasan jumlah temuan per severity. */
export function summarizeFindings(findings: ScanFinding[]): Record<Severity, number> {
  const out: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) out[f.severity] += 1;
  return out;
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface FindingsDiff {
  added: ScanFinding[];
  removed: ScanFinding[];
  unchanged: ScanFinding[];
}

/**
 * Bandingkan temuan dua scan berdasarkan judul yang dinormalisasi.
 * Catatan jujur: judul dibuat LLM, jadi bila judul berubah kata-katanya
 * antar scan, diff akan mencatatnya sebagai "baru" + "hilang" — bukan
 * bug, melainkan batas perbandingan berbasis judul.
 */
export function diffFindings(before: ScanFinding[], after: ScanFinding[]): FindingsDiff {
  const beforeMap = new Map<string, ScanFinding>();
  for (const f of before) {
    const key = normalizeTitle(f.title);
    if (!beforeMap.has(key)) beforeMap.set(key, f);
  }
  const afterMap = new Map<string, ScanFinding>();
  for (const f of after) {
    const key = normalizeTitle(f.title);
    if (!afterMap.has(key)) afterMap.set(key, f);
  }
  const added: ScanFinding[] = [];
  const unchanged: ScanFinding[] = [];
  for (const [key, f] of afterMap) {
    if (beforeMap.has(key)) unchanged.push(f);
    else added.push(f);
  }
  const removed: ScanFinding[] = [];
  for (const [key, f] of beforeMap) {
    if (!afterMap.has(key)) removed.push(f);
  }
  return { added, removed, unchanged };
}
