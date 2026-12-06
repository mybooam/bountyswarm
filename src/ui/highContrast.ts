/**
 * Mode kontras tinggi (Fase 28) — modul murni.
 *
 * Palet di sini adalah SATU-SATUNYA sumber nilai warna HC; aturan CSS
 * di styles.css memakai nilai yang sama persis (verify-phase28
 * memeriksa paritas keduanya). Rasio kontras mengikuti WCAG 2.x:
 * teks normal butuh ≥ 4.5:1 terhadap latarnya.
 *
 * Catatan: tombol memakai teks putih di atas --accent. Di varian gelap,
 * --accent (#7ab8ff) terlalu terang untuk teks putih (rasio ~2.1),
 * jadi CSS memakai teks hitam untuk tombol di HC gelap — lihat
 * styles.css. Modul ini menguji pasangan itu juga.
 *
 * Fase 30 — pilihan kontras tinggi adalah tri-state: 'auto' (ikut
 * prefers-contrast OS), 'on' (selalu nyala), 'off' (selalu mati).
 * Boolean lama dimigrasikan: true → 'on', false → 'auto' (false
 * lama tidak bisa dibedakan antara "sengaja dimatikan" vs "tidak
 * pernah diatur"; auto hanya mengaktifkan HC bila OS memintanya,
 * jadi migrasi ini aman).
 */
export interface ContrastPalette {
  bg: string;
  card: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  green: string;
  amber: string;
  danger: string;
  warnBg: string;
  warnBorder: string;
}

export const HIGH_CONTRAST_LIGHT: ContrastPalette = {
  bg: '#ffffff',
  card: '#ffffff',
  surface: '#ffffff',
  border: '#000000',
  text: '#000000',
  muted: '#1a1a1a',
  accent: '#003fa3',
  green: '#005a1e',
  amber: '#6b3d00',
  danger: '#a50000',
  warnBg: '#fff3cd',
  warnBorder: '#000000',
};

export const HIGH_CONTRAST_DARK: ContrastPalette = {
  bg: '#000000',
  card: '#000000',
  surface: '#0a0a0a',
  border: '#ffffff',
  text: '#ffffff',
  muted: '#e0e0e0',
  accent: '#7ab8ff',
  green: '#4ade80',
  amber: '#fbbf24',
  danger: '#ff6b6b',
  warnBg: '#2a2210',
  warnBorder: '#ffffff',
};

/** Luminansi relatif WCAG (0–1) dari warna hex #rrggbb. */
export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) throw new Error(`Warna hex tidak valid: ${hex}`);
  const channels = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** Rasio kontras WCAG antara dua warna hex (1–21). */
export function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/** Lolos WCAG AA untuk teks normal (≥ 4.5) atau teks besar (≥ 3.0). */
export function meetsWcagAa(fg: string, bg: string, largeText = false): boolean {
  return contrastRatio(fg, bg) >= (largeText ? 3.0 : 4.5);
}

/** Fase 30 — pilihan kontras tinggi: 'auto' = ikut prefers-contrast OS. */
export type HighContrastChoice = 'auto' | 'on' | 'off';

export const HIGH_CONTRAST_CHOICES: HighContrastChoice[] = ['auto', 'on', 'off'];

export const DEFAULT_HIGH_CONTRAST: HighContrastChoice = 'auto';

export const HIGH_CONTRAST_LABEL_KEYS: Record<HighContrastChoice, string> = {
  auto: 'settings.highContrastAuto',
  on: 'settings.highContrastOn',
  off: 'settings.highContrastOff',
};

/** Apakah kontras tinggi aktif untuk pilihan + preferensi OS saat ini. */
export function resolveHighContrast(choice: HighContrastChoice, osPrefersMore: boolean): boolean {
  return choice === 'on' ? true : choice === 'off' ? false : osPrefersMore;
}

/**
 * Bersihkan pilihan kontras tinggi dari simpanan; migrasikan boolean
 * lama (true → 'on', false → 'auto). Nilai lain → 'auto'.
 */
export function validateHighContrast(input: unknown): HighContrastChoice {
  if (input === true) return 'on';
  if (input === false) return 'auto';
  if (typeof input === 'string' && (HIGH_CONTRAST_CHOICES as string[]).includes(input)) {
    return input as HighContrastChoice;
  }
  return DEFAULT_HIGH_CONTRAST;
}
