import { describe, it, expect } from 'vitest';
import {
  THEME_FILE_VERSION,
  buildThemeFile,
  themeFilename,
  validateThemeFile,
  type ThemeFile,
} from '../src/theme/themeFile';

const validFile = (): ThemeFile => ({
  app: 'BountySwarm',
  kind: 'theme',
  version: THEME_FILE_VERSION,
  exportedAt: new Date().toISOString(),
  theme: { theme: 'dark', accent: { kind: 'custom', hex: '#123456' }, panelThemes: { history: 'dark', stats: 'light' } },
});

describe('buildThemeFile', () => {
  it('membungkus ketiga field tampilan + penanda file', () => {
    const file = buildThemeFile({ theme: 'dark', accent: { kind: 'preset', preset: 'teal' }, panelThemes: { history: 'dark' } });
    expect(file.app).toBe('BountySwarm');
    expect(file.kind).toBe('theme');
    expect(file.version).toBe(THEME_FILE_VERSION);
    expect(typeof file.exportedAt).toBe('string');
    expect(file.theme).toEqual({ theme: 'dark', accent: { kind: 'preset', preset: 'teal' }, panelThemes: { history: 'dark' }, highContrast: 'auto', fontSize: 'medium' });
  });

  it('membawa fontSize bila disetel', () => {
    const file = buildThemeFile({ theme: 'light', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, fontSize: 'large' });
    expect(file.theme.fontSize).toBe('large');
    const r = validateThemeFile(JSON.parse(JSON.stringify(file)) as unknown);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.theme.fontSize).toBe('large');
  });

  it('membawa highContrast bila disetel', () => {
    const file = buildThemeFile({ theme: 'light', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: 'on' });
    expect(file.theme.highContrast).toBe('on');
    const r = validateThemeFile(JSON.parse(JSON.stringify(file)) as unknown);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.theme.highContrast).toBe('on');
  });

  it('highContrast boolean lama dimigrasikan (true → on, false → auto)', () => {
    const rOn = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: true } });
    expect(rOn.ok).toBe(true);
    if (rOn.ok) expect(rOn.theme.highContrast).toBe('on');
    const rAuto = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: false } });
    expect(rAuto.ok).toBe(true);
    if (rAuto.ok) expect(rAuto.theme.highContrast).toBe('auto');
  });
});

describe('validateThemeFile', () => {
  it('build → validate roundtrip (semua field dipertahankan)', () => {
    const file = buildThemeFile({ theme: 'dark', accent: { kind: 'custom', hex: '#123456' }, panelThemes: { history: 'dark', stats: 'light' } });
    const r = validateThemeFile(JSON.parse(JSON.stringify(file)) as unknown);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.theme.theme).toBe('dark');
      expect(r.theme.accent).toEqual({ kind: 'custom', hex: '#123456' });
      expect(r.theme.panelThemes).toEqual({ history: 'dark', stats: 'light' });
    }
  });

  it('file valid (dibuat manual) lolos', () => {
    const r = validateThemeFile(validFile());
    expect(r.ok).toBe(true);
  });

  it('field tampilan hilang → default (bukan error)', () => {
    const r = validateThemeFile({ ...validFile(), theme: {} });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.theme.theme).toBe('system');
      expect(r.theme.accent).toEqual({ kind: 'preset', preset: 'blue' });
      expect(r.theme.panelThemes).toEqual({});
      expect(r.theme.highContrast).toBe('auto');
      expect(r.theme.fontSize).toBe('medium');
    }
    const r2 = validateThemeFile({ ...validFile(), theme: { theme: 'dark' } });
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.theme.accent).toEqual({ kind: 'preset', preset: 'blue' });
  });

  it('fontSize bukan salah satu dari keempatnya → ditolak', () => {
    const r = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, fontSize: 'huge' } });
    expect(r.ok).toBe(false);
    const r2 = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, fontSize: 'huge' } }, 'en');
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors.join(' ')).toContain('fontSize');
  });

  it('highContrast bukan tri-state/boolean → ditolak', () => {
    const r = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: 'ya' } });
    expect(r.ok).toBe(false);
    const r2 = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {}, highContrast: 'ya' } }, 'en');
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors.join(' ')).toContain('highContrast');
  });

  it('theme bukan salah satu dari ketiganya → ditolak', () => {
    const r = validateThemeFile({ ...validFile(), theme: { theme: 'ungu', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThan(0);
  });

  it('accent tak valid → ditolak (preset tak dikenal / hex buruk / kind aneh)', () => {
    const bad = [
      { kind: 'preset', preset: 'pink' },
      { kind: 'custom', hex: '123456' },
      { kind: 'custom', hex: '#zzzzzz' },
      { kind: 'aneh' },
      'biru',
    ];
    for (const accent of bad) {
      const r = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent, panelThemes: {} } });
      expect(r.ok).toBe(false);
    }
  });

  it('panelThemes tak valid → ditolak (panel tak dikenal / nilai tak valid / bukan objek)', () => {
    const bad = [{ bukanPanel: 'dark' }, { history: 'ungu' }, 'gelap', ['history']];
    for (const panelThemes of bad) {
      const r = validateThemeFile({ ...validFile(), theme: { theme: 'dark', accent: { kind: 'preset', preset: 'blue' }, panelThemes } });
      expect(r.ok).toBe(false);
    }
  });

  it('bukan objek / app / kind / versi / exportedAt salah → ditolak, semua error terkumpul', () => {
    expect(validateThemeFile(null).ok).toBe(false);
    expect(validateThemeFile('teks').ok).toBe(false);
    expect(validateThemeFile([]).ok).toBe(false);
    expect(validateThemeFile({ ...validFile(), app: 'Lain' }).ok).toBe(false);
    expect(validateThemeFile({ ...validFile(), kind: 'backup' }).ok).toBe(false);
    expect(validateThemeFile({ ...validFile(), version: 99 }).ok).toBe(false);
    expect(validateThemeFile({ ...validFile(), exportedAt: 123 }).ok).toBe(false);
    const r = validateThemeFile({ app: 'X', kind: 'y', version: 99, exportedAt: 5, theme: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThanOrEqual(4);
  });

  it('pesan error mengikuti bahasa (en)', () => {
    const r = validateThemeFile({ ...validFile(), theme: { theme: 'ungu', accent: { kind: 'preset', preset: 'blue' }, panelThemes: {} } }, 'en');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/unknown theme/);
  });

  it('tidak pernah throw (input apa pun)', () => {
    for (const bad of [undefined, null, 42, 'x', [], { theme: 'x' }, { theme: { accent: null } }]) {
      expect(() => validateThemeFile(bad)).not.toThrow();
      expect(validateThemeFile(bad).ok).toBe(false);
    }
  });
});

describe('themeFilename', () => {
  it('format bountyswarm-theme-YYYY-MM-DD.json', () => {
    expect(themeFilename(new Date('2026-12-06T10:00:00Z'))).toBe('bountyswarm-theme-2026-12-06.json');
  });
});
