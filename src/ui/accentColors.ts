/**
 * Warna aksen kustom (Fase 26) — modul murni.
 *
 * Aksen hanya mengubah variabel CSS --accent (tombol, link, fokus,
 * bilah grafik yang memakainya). Tiap preset punya pasangan hex
 * terang+gelap agar kontras tetap bagus di kedua tema. Varian gelap
 * untuk hex kustom diturunkan otomatis dengan lightenHex.
 *
 * Aksen bersifat global dan diwariskan ke panel lewat variabel CSS
 * (tema per-panel Fase 23 tidak diubah).
 */
export type PresetId = 'blue' | 'green' | 'purple' | 'orange' | 'red' | 'teal';

export interface AccentPreset {
  id: PresetId;
  /** Hex untuk tema terang. */
  light: string;
  /** Hex untuk tema gelap. */
  dark: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'blue', light: '#0b5fff', dark: '#2f81f7' },
  { id: 'green', light: '#1a7f37', dark: '#3fb950' },
  { id: 'purple', light: '#8250df', dark: '#a371f7' },
  { id: 'orange', light: '#bc4c00', dark: '#f0883e' },
  { id: 'red', light: '#d1242f', dark: '#ff7b72' },
  { id: 'teal', light: '#0f766e', dark: '#2dd4bf' },
];

export type AccentChoice = { kind: 'preset'; preset: PresetId } | { kind: 'custom'; hex: string };

/** Aksen default: preset biru — nilai yang sama dengan CSS sebelum Fase 26. */
export const DEFAULT_ACCENT: AccentChoice = { kind: 'preset', preset: 'blue' };

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHex(hex: unknown): hex is string {
  return typeof hex === 'string' && HEX_RE.test(hex);
}

/**
 * Terangkan hex sebesar `amount` (0–1) menuju putih.
 * lightenHex('#000000', 0.3) → '#4d4d4d'; putih tetap putih.
 */
export function lightenHex(hex: string, amount: number): string {
  const a = Math.min(1, Math.max(0, amount));
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  const mix = (c: number) => Math.round(c + (255 - c) * a);
  const toHex = (c: number) => c.toString(16).padStart(2, '0');
  return `#${toHex(mix(r))}${toHex(mix(g))}${toHex(mix(b))}`;
}

/** Pasangan hex terang+gelap untuk satu pilihan aksen. */
export function resolveAccent(choice: AccentChoice): { light: string; dark: string } {
  if (choice.kind === 'custom') {
    const hex = choice.hex.toLowerCase();
    return { light: hex, dark: lightenHex(hex, 0.3) };
  }
  const preset = ACCENT_PRESETS.find((p) => p.id === choice.preset);
  if (!preset) return { light: '#0b5fff', dark: '#2f81f7' };
  return { light: preset.light, dark: preset.dark };
}

/** Apakah pilihan ini sama dengan aksen default (preset biru). */
export function isDefaultAccent(choice: AccentChoice): boolean {
  return choice.kind === 'preset' && choice.preset === 'blue';
}

/** Bersihkan pilihan aksen dari simpanan (preset/hex tak valid → default). */
export function validateAccent(input: unknown): AccentChoice {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ...DEFAULT_ACCENT };
  const obj = input as Record<string, unknown>;
  if (obj.kind === 'preset' && typeof obj.preset === 'string' && (ACCENT_PRESETS as AccentPreset[]).some((p) => p.id === obj.preset)) {
    return { kind: 'preset', preset: obj.preset as PresetId };
  }
  if (obj.kind === 'custom' && isValidHex(obj.hex)) {
    return { kind: 'custom', hex: (obj.hex as string).toLowerCase() };
  }
  return { ...DEFAULT_ACCENT };
}
