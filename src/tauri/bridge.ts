/**
 * Bridge settings + KeyVault — Fase T3 migrasi Tauri.
 *
 * SATU API untuk dua backend: bila `window.bountyAPI` ada (Electron),
 * panggilannya didelegasikan ke sana; bila tidak ada (Tauri), panggil
 * command Rust lewat `invoke()` dari `@tauri-apps/api/core`.
 *
 * Tanda tangan fungsi-fungsi ini SAMA dengan `BountyAPI` di
 * `electron/preload.ts`, supaya migrasi call-site di App.tsx nanti
 * tinggal mengganti `window.bountyAPI.x(...)` menjadi `x(...)` dari
 * modul ini. TIDAK ADA call-site yang dimigrasi di T3 (App.tsx tidak
 * disentuh — alasannya di README § Migrasi Tauri — T3).
 *
 * Nama command + nama argumen invoke HARUS sama persis dengan command
 * Rust di `src-tauri/src/commands/`:
 *   get_settings()                     — tanpa argumen
 *   save_settings { input }            — input: AppSettings (JSON apa adanya)
 *   save_api_key { provider, api_key } — provider: string, api_key: string
 *   delete_api_key { provider }        — provider: string
 *   get_api_key_status()               — tanpa argumen
 *
 * Error: command Rust menolak invoke dengan `CommandError`
 * `{code, message, params?}`. Bila `code` ada di katalog
 * `src/i18n/errors.ts`, pesan diterjemahkan ke bahasa UI aktif
 * (`document.documentElement.lang`, yang di-set App.tsx — fallback
 * 'id'); bila kode tidak dikenal katalog, `message` dipakai apa adanya
 * (sama seperti error upstream Electron yang diteruskan mentah).
 * Error yang dilempar membawa `.code` seperti `CodedError`, supaya
 * penanganan error UI yang sudah ada (`e.message`) tetap bekerja.
 */
import { invoke } from '@tauri-apps/api/core';
import { errorMessage, type ErrorCode, type ErrorParams } from '../i18n/errors';
import type { Language } from '../i18n/strings';
import type { ApiProvider, AppSettings } from '../../electron/preload';

/** Bentuk error yang ditolak `invoke()` oleh command Rust. */
export interface CommandErrorShape {
  code: string;
  message: string;
  params?: ErrorParams;
}

export type BridgeKind = 'electron' | 'tauri';

/** Backend mana yang dipakai panggilan bridge saat ini. */
export function getBridgeKind(): BridgeKind {
  return typeof window !== 'undefined' && (window as unknown as { bountyAPI?: unknown }).bountyAPI
    ? 'electron'
    : 'tauri';
}

/** Bahasa UI aktif — dibaca dari `<html lang>`, fallback 'id'. */
function currentLanguage(): Language {
  if (typeof document === 'undefined') return 'id';
  return document.documentElement.lang === 'en' ? 'en' : 'id';
}

/**
 * Ubah penolakan invoke menjadi Error yang siap ditampilkan UI:
 * kode katalog → pesan terjemahan; kode tak dikenal → pesan mentah.
 * `.code` dipertahankan seperti `CodedError`.
 */
export function toBridgeError(e: unknown): Error {
  if (e !== null && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    const ce = e as CommandErrorShape;
    const translated = errorMessage(ce.code as ErrorCode, currentLanguage(), ce.params);
    const message = translated === ce.code ? ce.message || ce.code : translated;
    const err = new Error(message);
    (err as Error & { code: string }).code = ce.code;
    return err;
  }
  return e instanceof Error ? e : new Error(String(e));
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    // Tanpa argumen, invoke dipanggil dengan 1 parameter saja
    // (bukan `undefined` sebagai argumen kedua).
    return args === undefined ? await invoke<T>(command) : await invoke<T>(command, args);
  } catch (e) {
    throw toBridgeError(e);
  }
}

function electronApi() {
  return (window as unknown as { bountyAPI: {
    getSettings(): Promise<AppSettings>;
    saveSettings(settings: AppSettings): Promise<{ ok: boolean; settings: AppSettings }>;
    saveApiKey(provider: ApiProvider, apiKey: string): Promise<{ ok: boolean }>;
    deleteApiKey(provider: ApiProvider): Promise<{ ok: boolean }>;
    getApiKeyStatus(): Promise<{ configured: ApiProvider[]; encryptionAvailable: boolean }>;
  } }).bountyAPI;
}

/** Salinan settings saat ini. */
export async function getSettings(): Promise<AppSettings> {
  if (getBridgeKind() === 'electron') return electronApi().getSettings();
  return invokeCommand<AppSettings>('get_settings');
}

/** Validasi toleran + simpan settings; mengembalikan settings tersimpan. */
export async function saveSettings(settings: AppSettings): Promise<{ ok: boolean; settings: AppSettings }> {
  if (getBridgeKind() === 'electron') return electronApi().saveSettings(settings);
  return invokeCommand<{ ok: boolean; settings: AppSettings }>('save_settings', { input: settings });
}

/** Simpan API key (tidak pernah mengembalikan key material). */
export async function saveApiKey(provider: ApiProvider, apiKey: string): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().saveApiKey(provider, apiKey);
  return invokeCommand<{ ok: boolean }>('save_api_key', { provider, api_key: apiKey });
}

/** Hapus API key. */
export async function deleteApiKey(provider: ApiProvider): Promise<{ ok: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().deleteApiKey(provider);
  return invokeCommand<{ ok: boolean }>('delete_api_key', { provider });
}

/** Provider terkonfigurasi + apakah backend keychain OS tersedia. */
export async function getApiKeyStatus(): Promise<{ configured: ApiProvider[]; encryptionAvailable: boolean }> {
  if (getBridgeKind() === 'electron') return electronApi().getApiKeyStatus();
  return invokeCommand<{ configured: ApiProvider[]; encryptionAvailable: boolean }>('get_api_key_status');
}
