/**
 * Status pembaruan aplikasi — modul murni (tanpa Electron/fs).
 *
 * Dipakai bersama oleh main process (memegang status) dan renderer
 * (menampilkan status). Alurnya sengaja Boss-first: pemeriksaan dan
 * unduhan tidak pernah memasang apa pun sendiri — pemasangan hanya
 * terjadi saat Bos menekan "Pasang & Restart".
 */
import { t, type Language } from '../i18n/strings';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  /** Versi aplikasi yang sedang berjalan. */
  currentVersion: string;
  /** Versi terbaru di kanal rilis (bila ada). */
  availableVersion?: string;
  /** Persen unduhan 0–100 (hanya saat 'downloading'). */
  percent?: number;
  /** Pesan kesalahan (hanya saat 'error'). */
  error?: string;
  /** Terakhir kali pemeriksaan selesai (epoch ms), null bila belum pernah. */
  lastCheckedAt: number | null;
}

export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string }
  | { type: 'not-available' }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded' }
  | { type: 'error'; message: string };

export function initialUpdateState(currentVersion: string): UpdateState {
  return { status: 'idle', currentVersion, lastCheckedAt: null };
}

/** Reducer: satu event updater → status baru. */
export function applyUpdateEvent(state: UpdateState, event: UpdateEvent, nowMs: number = Date.now()): UpdateState {
  switch (event.type) {
    case 'checking':
      return { ...state, status: 'checking', error: undefined };
    case 'available':
      return { ...state, status: 'available', availableVersion: event.version, lastCheckedAt: nowMs };
    case 'not-available':
      return { ...state, status: 'up-to-date', availableVersion: undefined, lastCheckedAt: nowMs };
    case 'progress':
      return { ...state, status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(event.percent))) };
    case 'downloaded':
      return { ...state, status: 'downloaded', percent: 100 };
    case 'error':
      return { ...state, status: 'error', error: event.message, lastCheckedAt: nowMs };
  }
}

/** Satu baris status untuk UI. Fase 24 — param bahasa, default 'id'. */
export function formatUpdateStatus(state: UpdateState, lang: Language = 'id'): string {
  switch (state.status) {
    case 'idle':
      return t(lang, state.lastCheckedAt === null ? 'update.idleNever' : 'update.idleSession');
    case 'checking':
      return t(lang, 'update.checking');
    case 'available':
      return t(lang, 'update.available', { version: state.availableVersion ?? '?', current: state.currentVersion });
    case 'downloading':
      return t(lang, 'update.downloading', { version: state.availableVersion ?? '?', percent: state.percent ?? 0 });
    case 'downloaded':
      return t(lang, 'update.downloaded', { version: state.availableVersion ?? '?' });
    case 'up-to-date':
      return t(lang, 'update.upToDate', { version: state.currentVersion });
    case 'error':
      return t(lang, 'update.error', { error: state.error ?? t(lang, 'update.errorUnknown') });
  }
}
