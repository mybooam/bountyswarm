/**
 * Ukuran font aplikasi (Fase 29) — modul murni.
 *
 * Empat preset yang diterapkan lewat `document.documentElement.style.fontSize`
 * (basis rem). Semua `font-size: Npx` di styles.css sudah dikonversi ke rem
 * berbasis 16, jadi mengubah font-size root menskalakan seluruh huruf
 * aplikasi — padding/margin/border tetap px dan tidak ikut berubah.
 */
export type FontSizeChoice = 'small' | 'medium' | 'large' | 'xlarge';

export const FONT_SIZE_CHOICES: FontSizeChoice[] = ['small', 'medium', 'large', 'xlarge'];

/** Ukuran font root (px) per pilihan; medium = 16 sama dengan default browser. */
export const FONT_SIZE_PX: Record<FontSizeChoice, number> = {
  small: 14,
  medium: 16,
  large: 18,
  xlarge: 20,
};

export const DEFAULT_FONT_SIZE: FontSizeChoice = 'medium';

/** Kunci kamus i18n untuk label tiap pilihan (strings.ts). */
export const FONT_SIZE_LABEL_KEYS: Record<FontSizeChoice, string> = {
  small: 'settings.fontSizeSmall',
  medium: 'settings.fontSizeMedium',
  large: 'settings.fontSizeLarge',
  xlarge: 'settings.fontSizeXlarge',
};

/** Ukuran font root (px) untuk satu pilihan. */
export function resolveFontSize(choice: FontSizeChoice): number {
  return FONT_SIZE_PX[choice];
}

/** Bersihkan pilihan ukuran font dari simpanan (tak dikenal → 'medium'). */
export function validateFontSize(input: unknown): FontSizeChoice {
  if (typeof input === 'string' && (FONT_SIZE_CHOICES as string[]).includes(input)) {
    return input as FontSizeChoice;
  }
  return DEFAULT_FONT_SIZE;
}
