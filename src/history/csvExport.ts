/**
 * Ekspor riwayat scan ke CSV — modul murni (tanpa Electron/fs).
 *
 * Satu baris per temuan (kind=finding) dan per temuan yang disaring
 * (kind=discarded, dengan alasan); scan tanpa temuan apa pun tetap
 * muncul satu baris dengan kolom temuan kosong. Kolom tanggal memakai
 * ISO 8601 agar bisa diurutkan di spreadsheet. Quoting mengikuti RFC 4180:
 * field berisi koma, kutip, atau newline dibungkus "..." dengan kutip
 * digandakan.
 */
import type { ScanRecord } from './scanHistory';

export const CSV_HEADERS = [
  'scan_id',
  'tanggal',
  'target',
  'program',
  'terjadwal',
  'sumber',
  'tool',
  'target_langkah',
  'status_langkah',
  'jenis',
  'temuan',
  'severity',
  'confidence',
  'alasan_disaring',
] as const;

export function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function row(values: string[]): string {
  return values.map(escapeCsvField).join(',');
}

export function historyToCsv(history: ScanRecord[]): string {
  const lines: string[] = [CSV_HEADERS.join(',')];
  for (const record of history) {
    const date = new Date(record.createdAt).toISOString();
    const program = record.program ?? '';
    const scheduled = record.scheduleId ? 'ya' : 'tidak';
    // Langkah pertama dipakai sebagai konteks baris (tool scan utama).
    const firstStep = record.steps[0];
    const stepCols = firstStep
      ? [firstStep.tool, firstStep.target, firstStep.status]
      : ['', '', ''];
    const base = [record.id, date, record.target, program, scheduled, record.source, ...stepCols];
    const findings = record.findings.map((f) => ({
      kind: 'finding',
      title: f.title,
      severity: f.severity,
      confidence: f.confidence,
      reason: '',
    }));
    const discarded = record.discarded.map((d) => ({
      kind: 'discarded',
      title: d.title,
      severity: '',
      confidence: '',
      reason: d.reason,
    }));
    const items = [...findings, ...discarded];
    if (items.length === 0) {
      lines.push(row([...base, '', '', '', '', '']));
      continue;
    }
    for (const item of items) {
      lines.push(row([...base, item.kind, item.title, item.severity, item.confidence, item.reason]));
    }
  }
  return lines.join('\n') + '\n';
}

/** Nama file default: bountyswarm-riwayat-YYYY-MM-DD.csv (tanggal lokal). */
export function csvFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `bountyswarm-riwayat-${y}-${m}-${d}.csv`;
}
