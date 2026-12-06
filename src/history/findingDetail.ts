/**
 * Detail satu temuan — modul murni (tanpa Electron/fs).
 *
 * Konteks scan tidak selalu lengkap: dari Kotak Masuk (scan yang baru
 * selesai) tidak ada tanggal/program tersimpan, sedangkan dari Riwayat
 * ada semuanya. Field konteks yang tidak ada dihilangkan dari teks
 * salinan, bukan diisi tebakan.
 */
import type { Confidence, Finding, Severity } from '../agents/crew';
import { localeFor, t, type Language } from '../i18n/strings';

/**
 * Temuan versi longgar untuk modal: temuan dari Kotak Masuk (Finding)
 * punya bukti/reproduksi/rekomendasi, sedangkan temuan dari Riwayat
 * (ScanFinding) hanya menyimpan judul/severity/confidence — bagian
 * yang tidak ada dihilangkan dari tampilan, bukan diisi tebakan.
 */
export interface FindingLike {
  title: string;
  severity: Severity;
  confidence: Confidence;
  evidence?: string;
  reproduction?: string;
  recommendation?: string;
}

export type { Finding };

export interface FindingContext {
  target: string;
  program?: string | null;
  scannedAt?: number;
  source: string;
  scheduled?: boolean;
  tools: string[];
}

function section(title: string, body: string): string {
  return body.trim() === '' ? '' : `\n${title}:\n${body.trim()}\n`;
}

/** Teks lengkap satu temuan untuk disalin (tombol "Salin" di modal). Fase 24 — param bahasa, default 'id'. */
export function formatFindingCopy(finding: FindingLike, ctx: FindingContext, lang: Language = 'id'): string {
  const lines = [
    t(lang, 'finding.copyFinding', { title: finding.title }),
    t(lang, 'finding.copySeverity', { severity: finding.severity }),
    t(lang, 'finding.copyConfidence', { confidence: finding.confidence }),
    t(lang, 'finding.copyTarget', { target: ctx.target }),
  ];
  if (ctx.program) lines.push(t(lang, 'finding.copyProgram', { program: ctx.program }));
  if (typeof ctx.scannedAt === 'number') lines.push(t(lang, 'finding.copyScannedAt', { date: new Date(ctx.scannedAt).toLocaleString(localeFor(lang)) }));
  lines.push(t(lang, 'finding.copySource', { source: ctx.source }));
  if (ctx.scheduled) lines.push(t(lang, 'finding.copyScheduled'));
  if (ctx.tools.length > 0) lines.push(t(lang, 'finding.copyTools', { tools: ctx.tools.join(', ') }));
  return (
    lines.join('\n') +
    section(t(lang, 'finding.copyEvidence'), finding.evidence ?? '') +
    section(t(lang, 'finding.copyReproduction'), finding.reproduction ?? '') +
    section(t(lang, 'finding.copyRecommendation'), finding.recommendation ?? '')
  ).trim() + '\n';
}
