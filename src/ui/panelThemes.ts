import { t, type Language } from '../i18n/strings';

/**
 * Tema per-panel (Fase 23) — modul murni.
 *
 * Tiap kartu di aplikasi bisa punya tema sendiri: 'inherit' (ikut tema
 * global), 'dark', atau 'light'. Tombol di header kartu memutar
 * inherit → dark → light → inherit. Tema panel diterapkan lewat
 * atribut data-theme pada <section> — variabel CSS tema
 * (--bg/--card/--text/...) didefinisikan di [data-theme="dark"]
 * dan :root, jadi section yang punya data-theme sendiri mewariskan
 * nilainya ke semua isinya.
 */
export type PanelTheme = 'inherit' | 'dark' | 'light';

export const PANEL_THEMES: PanelTheme[] = ['inherit', 'dark', 'light'];

export const PANEL_IDS = [
  'dashboard',
  'team',
  'history',
  'hackerone',
  'stats',
  'weekly',
  'schedules',
  'settings',
] as const;

export type PanelId = (typeof PANEL_IDS)[number];

/** Fase 24 — label panel dari kamus i18n (panel.label.*). */
export function panelLabel(panelId: PanelId, lang: Language = 'id'): string {
  return t(lang, `panel.label.${panelId}`);
}

/** Urutan putaran tombol tema panel. */
export function cyclePanelTheme(current: PanelTheme): PanelTheme {
  const i = PANEL_THEMES.indexOf(current);
  return PANEL_THEMES[(i + 1) % PANEL_THEMES.length];
}

/** Nilai data-theme untuk section, atau null bila ikut tema global. */
export function resolvePanelTheme(
  panelThemes: Record<string, PanelTheme>,
  panelId: PanelId,
): 'dark' | 'light' | null {
  const t = panelThemes[panelId];
  return t === 'dark' || t === 'light' ? t : null;
}

/** Label tombol tema panel. Fase 24 — param bahasa, default 'id'. */
export function panelThemeLabel(theme: PanelTheme, lang: Language = 'id'): string {
  return theme === 'dark' ? t(lang, 'panel.themeDark') : theme === 'light' ? t(lang, 'panel.themeLight') : t(lang, 'panel.themeInherit');
}

/** Bersihkan peta tema panel dari simpanan (buang panel tak dikenal / nilai tak valid). */
export function validatePanelThemes(input: unknown): Record<string, PanelTheme> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return {};
  const out: Record<string, PanelTheme> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if ((PANEL_IDS as readonly string[]).includes(k) && (PANEL_THEMES as readonly string[]).includes(v as string)) {
      out[k] = v as PanelTheme;
    }
  }
  return out;
}
