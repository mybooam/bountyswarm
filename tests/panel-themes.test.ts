import { describe, it, expect } from 'vitest';
import {
  PANEL_IDS,
  cyclePanelTheme,
  panelLabel,
  panelThemeLabel,
  resolvePanelTheme,
  validatePanelThemes,
} from '../src/ui/panelThemes';

describe('cyclePanelTheme', () => {
  it('ikut tema → gelap → terang → ikut tema', () => {
    expect(cyclePanelTheme('inherit')).toBe('dark');
    expect(cyclePanelTheme('dark')).toBe('light');
    expect(cyclePanelTheme('light')).toBe('inherit');
  });
});

describe('resolvePanelTheme', () => {
  it('inherit / tidak ada → null (tanpa atribut data-theme)', () => {
    expect(resolvePanelTheme({}, 'history')).toBeNull();
    expect(resolvePanelTheme({ history: 'inherit' }, 'history')).toBeNull();
  });

  it('dark/light diteruskan apa adanya', () => {
    expect(resolvePanelTheme({ history: 'dark' }, 'history')).toBe('dark');
    expect(resolvePanelTheme({ stats: 'light' }, 'stats')).toBe('light');
  });
});

describe('panelThemeLabel', () => {
  it('label Indonesia per tema', () => {
    expect(panelThemeLabel('inherit')).toBe('Ikut tema');
    expect(panelThemeLabel('dark')).toBe('Gelap');
    expect(panelThemeLabel('light')).toBe('Terang');
  });

  it('Fase 24 — label Inggris bila lang=en', () => {
    expect(panelThemeLabel('inherit', 'en')).toBe('Follow theme');
    expect(panelThemeLabel('dark', 'en')).toBe('Dark');
    expect(panelThemeLabel('light', 'en')).toBe('Light');
  });
});

describe('panelLabel', () => {
  it('label panel per bahasa', () => {
    expect(panelLabel('history')).toBe('Riwayat Scan');
    expect(panelLabel('history', 'en')).toBe('Scan History');
    expect(panelLabel('settings', 'en')).toBe('Settings');
  });
});

describe('validatePanelThemes', () => {
  it('8 panel dikenal', () => {
    expect(PANEL_IDS).toHaveLength(8);
  });

  it('menyaring panel tak dikenal + nilai tak valid; bukan objek → {}', () => {
    expect(validatePanelThemes({ history: 'dark', stats: 'light' })).toEqual({ history: 'dark', stats: 'light' });
    expect(validatePanelThemes({ history: 'dark', bukanPanel: 'dark', weekly: 'ungu' })).toEqual({ history: 'dark' });
    expect(validatePanelThemes(null)).toEqual({});
    expect(validatePanelThemes('gelap')).toEqual({});
    expect(validatePanelThemes([])).toEqual({});
  });
});
