import { describe, it, expect } from 'vitest';
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  isDefaultAccent,
  lightenHex,
  resolveAccent,
  validateAccent,
} from '../src/ui/accentColors';

describe('ACCENT_PRESETS', () => {
  it('6 preset, masing-masing punya pasangan terang+gelap yang valid', () => {
    expect(ACCENT_PRESETS).toHaveLength(6);
    expect(ACCENT_PRESETS.map((p) => p.id)).toEqual(['blue', 'green', 'purple', 'orange', 'red', 'teal']);
    for (const p of ACCENT_PRESETS) {
      expect(p.light).toMatch(/^#[0-9a-f]{6}$/);
      expect(p.dark).toMatch(/^#[0-9a-f]{6}$/);
      expect(p.light).not.toBe(p.dark);
    }
  });

  it('preset biru adalah nilai default CSS lama', () => {
    expect(DEFAULT_ACCENT).toEqual({ kind: 'preset', preset: 'blue' });
    expect(resolveAccent(DEFAULT_ACCENT)).toEqual({ light: '#0b5fff', dark: '#2f81f7' });
  });

  it('resolve per preset memakai pasangan yang benar', () => {
    expect(resolveAccent({ kind: 'preset', preset: 'green' })).toEqual({ light: '#1a7f37', dark: '#3fb950' });
    expect(resolveAccent({ kind: 'preset', preset: 'teal' })).toEqual({ light: '#0f766e', dark: '#2dd4bf' });
  });
});

describe('lightenHex', () => {
  it('hitam diterangkan, putih tetap putih, clamp di 0–1', () => {
    expect(lightenHex('#000000', 0.3)).toBe('#4d4d4d');
    expect(lightenHex('#ffffff', 0.3)).toBe('#ffffff');
    expect(lightenHex('#000000', 0)).toBe('#000000');
    expect(lightenHex('#000000', 1)).toBe('#ffffff');
    expect(lightenHex('#000000', 2)).toBe('#ffffff');
    expect(lightenHex('#000000', -1)).toBe('#000000');
  });

  it('menerangkan tiap channel menuju putih', () => {
    expect(lightenHex('#0b5fff', 0.3)).toBe('#548fff');
  });
});

describe('resolveAccent custom', () => {
  it('hex kustom dipakai apa adanya (terang), gelap diturunkan otomatis', () => {
    expect(resolveAccent({ kind: 'custom', hex: '#123456' })).toEqual({ light: '#123456', dark: '#597189' });
  });

  it('hex kustom huruf besar dinormalisasi ke lowercase', () => {
    expect(resolveAccent({ kind: 'custom', hex: '#AABBCC' }).light).toBe('#aabbcc');
  });
});

describe('isDefaultAccent', () => {
  it('hanya preset biru yang default', () => {
    expect(isDefaultAccent({ kind: 'preset', preset: 'blue' })).toBe(true);
    expect(isDefaultAccent({ kind: 'preset', preset: 'green' })).toBe(false);
    expect(isDefaultAccent({ kind: 'custom', hex: '#0b5fff' })).toBe(false);
  });
});

describe('validateAccent', () => {
  it('preset tak dikenal / hex tak valid / bukan objek → default', () => {
    expect(validateAccent({ kind: 'preset', preset: 'pink' })).toEqual(DEFAULT_ACCENT);
    expect(validateAccent({ kind: 'custom', hex: 'biru' })).toEqual(DEFAULT_ACCENT);
    expect(validateAccent({ kind: 'custom', hex: '#12345' })).toEqual(DEFAULT_ACCENT);
    expect(validateAccent({ kind: 'custom', hex: '#gggggg' })).toEqual(DEFAULT_ACCENT);
    expect(validateAccent(null)).toEqual(DEFAULT_ACCENT);
    expect(validateAccent('blue')).toEqual(DEFAULT_ACCENT);
    expect(validateAccent(undefined)).toEqual(DEFAULT_ACCENT);
    expect(validateAccent({})).toEqual(DEFAULT_ACCENT);
  });

  it('preset valid + hex kustom valid lolos (hex dinormalisasi lowercase)', () => {
    expect(validateAccent({ kind: 'preset', preset: 'red' })).toEqual({ kind: 'preset', preset: 'red' });
    expect(validateAccent({ kind: 'custom', hex: '#FF8800' })).toEqual({ kind: 'custom', hex: '#ff8800' });
  });
});
