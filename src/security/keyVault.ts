/**
 * KeyVault — MAIN PROCESS ONLY.
 *
 * Never import this file from the renderer (or from preload).
 * API keys are encrypted with Electron's `safeStorage` (OS keychain /
 * DPAPI / libsecret) and the ciphertext is stored as base64 in a single
 * file under `app.getPath('userData')`. Plaintext keys live only in
 * memory, only in the main process, and are never logged.
 *
 * Linux note: `safeStorage.isEncryptionAvailable()` is false when no
 * secret service (e.g. gnome-keyring) is running. In that case we FAIL
 * CLOSED — we do NOT fall back to a plaintext file. The UI surfaces
 * this so the Boss can start a keyring / use a machine with one.
 */
import { safeStorage, app } from 'electron';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

export const SUPPORTED_PROVIDERS = ['gemini', 'deepseek', 'ollama', 'claude', 'hackerone'] as const;
export type ApiProvider = (typeof SUPPORTED_PROVIDERS)[number];

export function isSupportedProvider(value: unknown): value is ApiProvider {
  return typeof value === 'string' && (SUPPORTED_PROVIDERS as readonly string[]).includes(value);
}

function keysFilePath(): string {
  return join(app.getPath('userData'), 'keys.enc.json');
}

type EncryptedStore = Partial<Record<ApiProvider, string>>; // base64 ciphertext

async function readStore(): Promise<EncryptedStore> {
  try {
    const raw = await fs.readFile(keysFilePath(), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    // Only keep known providers, string values — ignore anything else.
    const out: EncryptedStore = {};
    for (const p of SUPPORTED_PROVIDERS) {
      const v = (parsed as Record<string, unknown>)[p];
      if (typeof v === 'string') out[p] = v;
    }
    return out;
  } catch {
    return {}; // missing / corrupt file => empty store (never crash on it)
  }
}

async function writeStore(store: EncryptedStore): Promise<void> {
  const dir = app.getPath('userData');
  await fs.mkdir(dir, { recursive: true });
  // 0o600: owner-only, even though the content is already encrypted.
  await fs.writeFile(keysFilePath(), JSON.stringify(store, null, 2), { mode: 0o600 });
}

export class KeyVault {
  /** Throws if the OS encryption backend is unavailable. Callers surface this to the UI. */
  assertEncryptionAvailable(): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        'safeStorage encryption is not available on this machine (no OS keychain / secret service). ' +
          'Start gnome-keyring / KWallet, or run BountySwarm on a machine with one. Keys will NOT be stored in plaintext.',
      );
    }
  }

  async saveApiKey(provider: ApiProvider, apiKey: string): Promise<void> {
    if (!isSupportedProvider(provider)) throw new Error(`Unsupported provider: ${String(provider)}`);
    const key = apiKey.trim();
    if (key.length < 8 || key.length > 512) throw new Error('API key looks invalid (length 8–512 expected).');
    this.assertEncryptionAvailable();
    const encrypted = safeStorage.encryptString(key);
    const store = await readStore();
    store[provider] = encrypted.toString('base64');
    await writeStore(store);
    // Deliberately no logging of the key, its length, or a prefix.
  }

  async getApiKey(provider: ApiProvider): Promise<string | null> {
    if (!isSupportedProvider(provider)) return null;
    this.assertEncryptionAvailable();
    const store = await readStore();
    const b64 = store[provider];
    if (!b64) return null;
    return safeStorage.decryptString(Buffer.from(b64, 'base64'));
  }

  async hasApiKey(provider: ApiProvider): Promise<boolean> {
    const store = await readStore();
    return typeof store[provider] === 'string';
  }

  async listConfiguredProviders(): Promise<ApiProvider[]> {
    const store = await readStore();
    return SUPPORTED_PROVIDERS.filter((p) => typeof store[p] === 'string');
  }

  async deleteApiKey(provider: ApiProvider): Promise<void> {
    const store = await readStore();
    delete store[provider];
    await writeStore(store);
  }
}
