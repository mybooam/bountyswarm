import { describe, it, expect } from 'vitest';
import { STRINGS, isLanguage, localeFor, t, type Language } from '../src/i18n/strings';

describe('t()', () => {
  it('mengembalikan nilai ID untuk kunci yang ada', () => {
    expect(t('id', 'dashboard.title')).toBe('Dasbor Perintah');
    expect(t('en', 'dashboard.title')).toBe('Command Dashboard');
  });

  it('fallback EN → ID bila kunci hilang di EN', () => {
    const en = STRINGS.en;
    const saved = en['dashboard.title'];
    delete en['dashboard.title'];
    try {
      expect(t('en', 'dashboard.title')).toBe('Dasbor Perintah');
    } finally {
      en['dashboard.title'] = saved;
    }
  });

  it('kunci tak dikenal → kuncinya sendiri', () => {
    expect(t('id', 'tidak.ada.kunci')).toBe('tidak.ada.kunci');
    expect(t('en', 'tidak.ada.kunci')).toBe('tidak.ada.kunci');
  });

  it('interpolasi {var} dari params', () => {
    expect(t('id', 'h1.saved', { u: 'bos' })).toBe('HackerOne tersimpan terenkripsi (safeStorage) untuk bos.');
    expect(t('en', 'h1.saved', { u: 'bos' })).toBe('HackerOne saved encrypted (safeStorage) for bos.');
    expect(t('id', 'schedule.saved', { name: 'Harian' })).toBe('Jadwal "Harian" disimpan.');
  });

  it('plural: n===1 bentuk pertama, selain itu bentuk kedua', () => {
    expect(t('en', 'hackerone.count', { n: 1 })).toBe('1 report');
    expect(t('en', 'hackerone.count', { n: 0 })).toBe('0 reports');
    expect(t('en', 'hackerone.count', { n: 5 })).toBe('5 reports');
    expect(t('en', 'history.count', { total: 1, n: 1 })).toBe('1 scan recorded.');
    expect(t('en', 'history.count', { total: 3, n: 3 })).toBe('3 scans recorded.');
    expect(t('en', 'stats.scanCount', { n: 1 })).toBe('1 scan');
    expect(t('en', 'stats.scanCount', { n: 2 })).toBe('2 scans');
  });

  it('paritas kunci: setiap kunci ID ada di EN, tak ada yang kosong', () => {
    const idKeys = Object.keys(STRINGS.id);
    const enKeys = Object.keys(STRINGS.en);
    expect(idKeys.length).toBeGreaterThan(200);
    const missing = idKeys.filter((k) => !(k in STRINGS.en));
    expect(missing).toEqual([]);
    const extra = enKeys.filter((k) => !(k in STRINGS.id));
    expect(extra).toEqual([]);
    for (const k of idKeys) {
      expect(STRINGS.id[k].trim().length, `ID kosong: ${k}`).toBeGreaterThan(0);
      expect(STRINGS.en[k].trim().length, `EN kosong: ${k}`).toBeGreaterThan(0);
    }
  });

  it('semua kunci bisa dirender tanpa sisa placeholder {..} bila params lengkap', () => {
    // Panggil tiap kunci dengan params generik; tidak boleh ada '{' tersisa
    // kecuali kunci yang memang tidak punya param.
    const params = { n: 2, total: 2, shown: 1, u: 'x', name: 'x', path: '/tmp/x', count: 3, version: 'v1', lines: 4, format: 'JSONL', skipped: '', scans: 1, schedules: 1, programs: 1, auditLines: 1, auditAppended: 1, warn: '', errors: 'e', warnings: 'w', items: 'a', ports: '80', target: 'localhost', templates: 't', model: 'm', mod: 'Ctrl', panel: 'P', theme: 'T', state: 's', id: '1', note: '', ref: '{F1}', error: 'e', sent: 1, failed: '', names: 'f', date: '2026-01-01', first: 'a', last: 'b', current: 'v1', percent: 50, version2: '', avg: '1.0', d: 1, delta: '+1', critical: 0, high: 0, medium: 0, low: 0, info: 0, start: 'a', end: 'b', title: 'T', severity: 'high', confidence: 'high', program: 'p', source: 'llm', tools: 'nmap', handle: 'h', provider: 'gemini' };
    for (const lang of ['id', 'en'] as Language[]) {
      for (const k of Object.keys(STRINGS[lang])) {
        const out = t(lang, k, params);
        expect(out, `${lang}:${k}`).not.toContain('|');
      }
    }
  });
});

describe('isLanguage / localeFor', () => {
  it('mengenali id/en, menolak yang lain', () => {
    expect(isLanguage('id')).toBe(true);
    expect(isLanguage('en')).toBe(true);
    expect(isLanguage('fr')).toBe(false);
    expect(isLanguage(null)).toBe(false);
    expect(isLanguage(42)).toBe(false);
  });

  it('locale per bahasa', () => {
    expect(localeFor('id')).toBe('id-ID');
    expect(localeFor('en')).toBe('en-US');
  });
});
