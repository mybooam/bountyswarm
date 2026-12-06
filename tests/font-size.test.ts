import { describe, it, expect } from 'vitest';
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_CHOICES,
  FONT_SIZE_LABEL_KEYS,
  FONT_SIZE_PX,
  resolveFontSize,
  validateFontSize,
} from '../src/ui/fontSize';

describe('fontSize', () => {
  it('empat preset dengan px yang benar (basis 16)', () => {
    expect(FONT_SIZE_CHOICES).toEqual(['small', 'medium', 'large', 'xlarge']);
    expect(FONT_SIZE_PX).toEqual({ small: 14, medium: 16, large: 18, xlarge: 20 });
    expect(resolveFontSize('small')).toBe(14);
    expect(resolveFontSize('medium')).toBe(16);
    expect(resolveFontSize('large')).toBe(18);
    expect(resolveFontSize('xlarge')).toBe(20);
  });

  it('default medium (16px = default browser)', () => {
    expect(DEFAULT_FONT_SIZE).toBe('medium');
    expect(resolveFontSize(DEFAULT_FONT_SIZE)).toBe(16);
  });

  it('validate: pilihan dikenal lolos, sisanya → medium', () => {
    expect(validateFontSize('small')).toBe('small');
    expect(validateFontSize('xlarge')).toBe('xlarge');
    expect(validateFontSize('huge')).toBe('medium');
    expect(validateFontSize('MEDIUM')).toBe('medium');
    expect(validateFontSize(18)).toBe('medium');
    expect(validateFontSize(null)).toBe('medium');
    expect(validateFontSize(undefined)).toBe('medium');
    expect(validateFontSize({})).toBe('medium');
  });

  it('setiap pilihan punya kunci label kamus', () => {
    for (const choice of FONT_SIZE_CHOICES) {
      expect(FONT_SIZE_LABEL_KEYS[choice]).toBe(`settings.fontSize${choice[0].toUpperCase()}${choice.slice(1)}`);
    }
  });
});
