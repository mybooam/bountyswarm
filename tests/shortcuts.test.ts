import { describe, it, expect } from 'vitest';
import { SHORTCUTS, formatShortcutLabel, matchShortcut, type KeyEventLike } from '../src/ui/shortcuts';

const ev = (over: Partial<KeyEventLike> = {}): KeyEventLike => ({
  key: 'k',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});

describe('matchShortcut', () => {
  it('mencocokkan semua pintasan yang terdaftar', () => {
    expect(matchShortcut(ev({ key: 'k', ctrlKey: true }))).toBe('focus-command');
    expect(matchShortcut(ev({ key: 'K', metaKey: true }))).toBe('focus-command');
    expect(matchShortcut(ev({ key: 'Enter', ctrlKey: true }))).toBe('send-command');
    expect(matchShortcut(ev({ key: 's', ctrlKey: true, shiftKey: true }))).toBe('run-full-scan');
    expect(matchShortcut(ev({ key: 'e', metaKey: true }))).toBe('export-markdown');
    expect(matchShortcut(ev({ key: '/', shiftKey: false }))).toBe('focus-search');
    expect(matchShortcut(ev({ key: 'f', ctrlKey: true, shiftKey: true }))).toBe('toggle-focus');
    expect(matchShortcut(ev({ key: 'F', metaKey: true, shiftKey: true }))).toBe('toggle-focus');
    expect(matchShortcut(ev({ key: '?', shiftKey: true }))).toBe('toggle-help');
  });

  it('menolak kombinasi yang salah', () => {
    expect(matchShortcut(ev({ key: 'k' }))).toBeNull(); // tanpa modifier
    expect(matchShortcut(ev({ key: 'k', ctrlKey: true, altKey: true }))).toBeNull(); // alt tambahan
    expect(matchShortcut(ev({ key: 's', ctrlKey: true }))).toBeNull(); // shift hilang
    expect(matchShortcut(ev({ key: 's', shiftKey: true }))).toBeNull(); // ctrl hilang
    expect(matchShortcut(ev({ key: '?', shiftKey: false }))).toBeNull(); // ? tanpa shift
    expect(matchShortcut(ev({ key: 'x', ctrlKey: true }))).toBeNull(); // tombol tidak dikenal
  });

  it('daftar pintasan lengkap: 7 entri, id unik', () => {
    expect(SHORTCUTS).toHaveLength(7);
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(7);
  });
});

describe('formatShortcutLabel', () => {
  it('mac pakai ⌘, lainnya pakai Ctrl', () => {
    const k = SHORTCUTS.find((s) => s.id === 'focus-command')!;
    expect(formatShortcutLabel(k, true)).toBe('⌘ + K');
    expect(formatShortcutLabel(k, false)).toBe('Ctrl + K');
    const help = SHORTCUTS.find((s) => s.id === 'toggle-help')!;
    expect(formatShortcutLabel(help, false)).toBe('Shift + ?');
  });
});
