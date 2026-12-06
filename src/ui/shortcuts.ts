/**
 * Pintasan keyboard — modul murni (tanpa DOM/React).
 *
 * Aturan: pintasan TIDAK PERNAH menjalankan tool tanpa persetujuan —
 * 'run-full-scan' hanya memicu pipeline interaktif yang tetap meminta
 * persetujuan per langkah di UI; 'export-markdown' hanya membuka dialog
 * simpan. Saat modal persetujuan terbuka, semua pintasan dimatikan
 * (ditegakkan di App, bukan di sini).
 */
export type ShortcutId = 'focus-command' | 'send-command' | 'run-full-scan' | 'export-markdown' | 'toggle-help' | 'focus-search' | 'toggle-focus';

export interface ShortcutDef {
  id: ShortcutId;
  /** e.key yang diharapkan (huruf dibandingkan case-insensitive). */
  key: string;
  /** true = butuh Ctrl (Windows/Linux) atau Cmd (macOS). */
  ctrlOrCmd: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Fase 24 — kunci kamus i18n untuk deskripsi (shortcuts.desc.*). */
  descriptionKey: string;
}

export const SHORTCUTS: ShortcutDef[] = [
  { id: 'focus-command', key: 'k', ctrlOrCmd: true, descriptionKey: 'shortcuts.desc.focusCommand' },
  { id: 'send-command', key: 'Enter', ctrlOrCmd: true, descriptionKey: 'shortcuts.desc.sendCommand' },
  { id: 'run-full-scan', key: 's', ctrlOrCmd: true, shift: true, descriptionKey: 'shortcuts.desc.runFullScan' },
  { id: 'export-markdown', key: 'e', ctrlOrCmd: true, descriptionKey: 'shortcuts.desc.exportMarkdown' },
  { id: 'focus-search', key: '/', ctrlOrCmd: false, descriptionKey: 'shortcuts.desc.focusSearch' },
  { id: 'toggle-focus', key: 'f', ctrlOrCmd: true, shift: true, descriptionKey: 'shortcuts.desc.toggleFocus' },
  { id: 'toggle-help', key: '?', ctrlOrCmd: false, shift: true, descriptionKey: 'shortcuts.desc.toggleHelp' },
];

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Cocokkan event keyboard ke satu pintasan, atau null bila bukan pintasan. */
export function matchShortcut(e: KeyEventLike): ShortcutId | null {
  for (const def of SHORTCUTS) {
    const keyMatches = def.key.length === 1 ? e.key.toLowerCase() === def.key.toLowerCase() : e.key === def.key;
    if (!keyMatches) continue;
    if (def.ctrlOrCmd && !(e.ctrlKey || e.metaKey)) continue;
    if (!def.ctrlOrCmd && (e.ctrlKey || e.metaKey)) continue;
    if ((def.shift ?? false) !== e.shiftKey) continue;
    if ((def.alt ?? false) !== e.altKey) continue;
    return def.id;
  }
  return null;
}

/** Label tampilan untuk satu pintasan, mis. "Ctrl K" atau "⌘ K" (macOS). */
export function formatShortcutLabel(def: ShortcutDef, isMac: boolean): string {
  const mod = def.ctrlOrCmd ? (isMac ? '⌘' : 'Ctrl') : '';
  const parts = [mod, def.shift ? 'Shift' : '', def.alt ? 'Alt' : '', def.key.length === 1 ? def.key.toUpperCase() : def.key].filter(Boolean);
  return parts.join(' + ');
}
