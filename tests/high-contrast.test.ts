import { describe, it, expect } from 'vitest';
import {
  HIGH_CONTRAST_DARK,
  HIGH_CONTRAST_LIGHT,
  contrastRatio,
  meetsWcagAa,
  relativeLuminance,
  resolveHighContrast,
  validateHighContrast,
} from '../src/ui/highContrast';

describe('contrastRatio', () => {
  it('hitam vs putih = 21, simetris', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 2);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 2);
  });

  it('nilai yang dikenal: #767676 di atas putih ≈ 4.54', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 1);
  });

  it('hex tak valid → throw', () => {
    expect(() => relativeLuminance('bukan-hex')).toThrow();
    expect(() => relativeLuminance('#12345')).toThrow();
  });

  it('meetsWcagAa: ambang 4.5 (teks normal) vs 3.0 (teks besar)', () => {
    expect(meetsWcagAa('#767676', '#ffffff')).toBe(true);
    expect(meetsWcagAa('#777777', '#ffffff')).toBe(false);
    expect(meetsWcagAa('#777777', '#ffffff', true)).toBe(true);
  });
});

describe('palet kontras tinggi lolos WCAG AA (≥ 4.5)', () => {
  const variants = { terang: HIGH_CONTRAST_LIGHT, gelap: HIGH_CONTRAST_DARK } as const;
  for (const [name, p] of Object.entries(variants)) {
    it(`varian ${name}: teks/muted/aksen/warna status di atas bg`, () => {
      for (const fg of [p.text, p.muted, p.accent, p.green, p.amber, p.danger]) {
        expect(meetsWcagAa(fg, p.bg), `${name}: ${fg} di atas ${p.bg}`).toBe(true);
      }
    });
    it(`varian ${name}: teks/muted di atas card + surface`, () => {
      for (const bg of [p.card, p.surface]) {
        expect(meetsWcagAa(p.text, bg), `${name}: teks di atas ${bg}`).toBe(true);
        expect(meetsWcagAa(p.muted, bg), `${name}: muted di atas ${bg}`).toBe(true);
      }
    });
    it(`varian ${name}: teks di atas warn-bg (kotak safety)`, () => {
      expect(meetsWcagAa(p.text, p.warnBg), `${name}: teks di atas ${p.warnBg}`).toBe(true);
    });
  }

  it('tombol: putih di atas aksen terang lolos; hitam di atas aksen gelap lolos', () => {
    expect(meetsWcagAa('#ffffff', HIGH_CONTRAST_LIGHT.accent)).toBe(true);
    expect(meetsWcagAa('#000000', HIGH_CONTRAST_DARK.accent)).toBe(true);
  });

  it('tombol: putih di atas aksen gelap TIDAK lolos — itulah alasan CSS memakai teks hitam di HC gelap', () => {
    expect(meetsWcagAa('#ffffff', HIGH_CONTRAST_DARK.accent)).toBe(false);
    expect(contrastRatio('#ffffff', HIGH_CONTRAST_DARK.accent)).toBeLessThan(3);
  });
});

describe('resolveHighContrast (Fase 30 — tri-state)', () => {
  it('auto mengikuti OS; on selalu nyala; off selalu mati', () => {
    expect(resolveHighContrast('auto', true)).toBe(true);
    expect(resolveHighContrast('auto', false)).toBe(false);
    expect(resolveHighContrast('on', true)).toBe(true);
    expect(resolveHighContrast('on', false)).toBe(true);
    expect(resolveHighContrast('off', true)).toBe(false);
    expect(resolveHighContrast('off', false)).toBe(false);
  });
});

describe('validateHighContrast (Fase 30 — migrasi boolean lama)', () => {
  it('tri-state lolos apa adanya', () => {
    expect(validateHighContrast('auto')).toBe('auto');
    expect(validateHighContrast('on')).toBe('on');
    expect(validateHighContrast('off')).toBe('off');
  });

  it('boolean lama dimigrasikan: true → on, false → auto', () => {
    expect(validateHighContrast(true)).toBe('on');
    expect(validateHighContrast(false)).toBe('auto');
  });

  it('nilai lain → auto', () => {
    expect(validateHighContrast('ya')).toBe('auto');
    expect(validateHighContrast(1)).toBe('auto');
    expect(validateHighContrast(null)).toBe('auto');
    expect(validateHighContrast(undefined)).toBe('auto');
  });
});
