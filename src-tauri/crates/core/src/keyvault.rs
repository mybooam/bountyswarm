//! KeyVault — port setia `src/security/keyVault.ts`.
//!
//! Perbedaan format (SATU, didokumentasikan — lihat README § Migrasi
//! Tauri — T2): Electron menyimpan ciphertext `safeStorage` di
//! `keys.enc.json`; Tauri menyimpan tiap provider sebagai SATU entri
//! keychain OS (service `id.mybooam.bountyswarm`, username = nama
//! provider) via crate `keyring`. File `keys.enc.json` TIDAK dipakai
//! lagi — pengguna memasukkan ulang key sekali di Tauri; tidak ada
//! migrasi otomatis file lama di T2.
//!
//! Yang dipertahankan dari Electron:
//! - Provider harus salah satu dari 5 yang dikenal.
//! - Key di-trim, panjang 8–512 (dihitung per karakter).
//! - FAIL CLOSED: backend OS tidak tersedia → error jelas, TIDAK PERNAH
//!   simpan plaintext.
//! - `has`/`list` bekerja TANPA membaca plaintext key. Karena keyring
//!   tidak punya API "apakah entri ada", kehadiran provider dicatat di
//!   file metadata `<userData>/keys.json` (`{"providers": [...]}` —
//!   hanya nama provider, tanpa secret). File metadata adalah sumber
//!   kebenaran soal "terkonfigurasi tidaknya", sama seperti dulu
//!   `keys.enc.json` adalah sumber kebenaran isi store.
//! - File metadata rusak/hilang → store dianggap kosong (tidak crash).
//!
//! Testability: akses keychain dibungkus trait `SecretStore`.
//! `KeyringStore` = implementasi asli; `MemoryStore` = in-memory untuk
//! test. Di sandbox TIDAK ADA Secret Service yang jalan — test TIDAK
//! bergantung pada keychain OS hidup.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;
use thiserror::Error;

/// Provider API yang didukung — sama persis dengan `SUPPORTED_PROVIDERS` di TS.
pub const SUPPORTED_PROVIDERS: [&str; 5] = ["gemini", "deepseek", "ollama", "claude", "hackerone"];

/// Service keychain OS untuk semua entri BountySwarm.
pub const KEYCHAIN_SERVICE: &str = "id.mybooam.bountyswarm";

/// Panjang key setelah trim: 8–512 (sama seperti TS).
pub const MIN_KEY_LEN: usize = 8;
pub const MAX_KEY_LEN: usize = 512;

/// Nama file metadata (daftar provider terkonfigurasi, tanpa secret).
pub const METADATA_FILENAME: &str = "keys.json";

pub fn is_supported_provider(value: &str) -> bool {
    SUPPORTED_PROVIDERS.contains(&value)
}

#[derive(Debug, Error)]
pub enum KeyVaultError {
    #[error("Unsupported provider: {0}")]
    UnsupportedProvider(String),
    #[error("API key looks invalid (length 8–512 expected).")]
    InvalidKeyLength,
    #[error("OS keychain backend is not available: {0}")]
    BackendUnavailable(String),
    #[error("Key metadata could not be read or written: {0}")]
    MetadataIo(#[from] io::Error),
}

/// Error dari satu operasi keychain. `Failed` mencakup semua kegagalan
/// backend (platform failure, tidak ada akses, dsb.); "tidak ada entri"
/// BUKAN error — diwakili `Ok(None)` / `Ok(())` oleh implementasi.
#[derive(Debug, Error)]
pub enum StoreError {
    #[error("keychain operation failed: {0}")]
    Failed(String),
}

/// Akses keychain minimal yang dibutuhkan KeyVault.
pub trait SecretStore: Send + Sync {
    fn set(&self, service: &str, user: &str, secret: &str) -> Result<(), StoreError>;
    /// `Ok(None)` bila tidak ada entri.
    fn get(&self, service: &str, user: &str) -> Result<Option<String>, StoreError>;
    /// Menghapus entri; tidak ada entri → `Ok(())`.
    fn delete(&self, service: &str, user: &str) -> Result<(), StoreError>;
}

/// User keychain yang dipakai untuk probe ketersediaan backend.
/// Tidak pernah ditulis oleh BountySwarm — hanya dibaca.
pub const PROBE_USER: &str = "__bountyswarm_probe__";

/// Apakah backend keychain OS tersedia — probe read-only: baca entri
/// yang tidak pernah ada. `Ok(_)` (ada entri ATAU `NoEntry`) berarti
/// backend menjawab; `Err` berarti backend mati/tidak terjangkau.
/// Tidak pernah panic dan tidak pernah menulis apa pun.
pub fn encryption_available<S: SecretStore>(store: &S) -> bool {
    matches!(store.get(KEYCHAIN_SERVICE, PROBE_USER), Ok(_))
}

/// Implementasi asli: crate `keyring` (Secret Service Linux / DPAPI
/// Windows / Keychain macOS). Satu entri per provider.
pub struct KeyringStore;

impl SecretStore for KeyringStore {
    fn set(&self, service: &str, user: &str, secret: &str) -> Result<(), StoreError> {
        let entry =
            keyring::Entry::new(service, user).map_err(|e| StoreError::Failed(e.to_string()))?;
        entry
            .set_password(secret)
            .map_err(|e| StoreError::Failed(e.to_string()))
    }

    fn get(&self, service: &str, user: &str) -> Result<Option<String>, StoreError> {
        let entry =
            keyring::Entry::new(service, user).map_err(|e| StoreError::Failed(e.to_string()))?;
        match entry.get_password() {
            Ok(pw) => Ok(Some(pw)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(StoreError::Failed(e.to_string())),
        }
    }

    fn delete(&self, service: &str, user: &str) -> Result<(), StoreError> {
        let entry =
            keyring::Entry::new(service, user).map_err(|e| StoreError::Failed(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(StoreError::Failed(e.to_string())),
        }
    }
}

/// Implementasi in-memory untuk test (tidak menyentuh keychain OS).
pub struct MemoryStore {
    map: Mutex<HashMap<(String, String), String>>,
}

impl MemoryStore {
    pub fn new() -> Self {
        Self {
            map: Mutex::new(HashMap::new()),
        }
    }
}

impl Default for MemoryStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretStore for MemoryStore {
    fn set(&self, service: &str, user: &str, secret: &str) -> Result<(), StoreError> {
        self.map.lock().unwrap().insert(
            (service.to_string(), user.to_string()),
            secret.to_string(),
        );
        Ok(())
    }

    fn get(&self, service: &str, user: &str) -> Result<Option<String>, StoreError> {
        Ok(self
            .map
            .lock()
            .unwrap()
            .get(&(service.to_string(), user.to_string()))
            .cloned())
    }

    fn delete(&self, service: &str, user: &str) -> Result<(), StoreError> {
        self.map
            .lock()
            .unwrap()
            .remove(&(service.to_string(), user.to_string()));
        Ok(())
    }
}

/// KeyVault: simpan/ambil/hapus API key per provider.
///
/// `S` adalah backend keychain (`KeyringStore` untuk produksi,
/// `MemoryStore` untuk test). File metadata `keys.json` di
/// `user_data_dir` mencatat provider yang terkonfigurasi.
pub struct KeyVault<S: SecretStore> {
    store: S,
    user_data_dir: PathBuf,
}

impl<S: SecretStore> KeyVault<S> {
    pub fn new(store: S, user_data_dir: impl Into<PathBuf>) -> Self {
        Self {
            store,
            user_data_dir: user_data_dir.into(),
        }
    }

    fn metadata_path(&self) -> PathBuf {
        self.user_data_dir.join(METADATA_FILENAME)
    }

    /// Baca daftar provider terkonfigurasi dari metadata.
    /// File hilang/rusak/bukan objek → set kosong (tidak pernah crash).
    fn read_configured(&self) -> HashSet<String> {
        let Ok(raw) = fs::read_to_string(self.metadata_path()) else {
            return HashSet::new();
        };
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) else {
            return HashSet::new();
        };
        let Some(list) = parsed.get("providers").and_then(|v| v.as_array()) else {
            return HashSet::new();
        };
        list.iter()
            .filter_map(|v| v.as_str())
            .filter(|p| is_supported_provider(p))
            .map(|p| p.to_string())
            .collect()
    }

    fn write_configured(&self, set: &HashSet<String>) -> io::Result<()> {
        let mut providers: Vec<&String> = set.iter().collect();
        providers.sort();
        let doc = serde_json::json!({ "providers": providers });
        let text = serde_json::to_string_pretty(&doc)
            .unwrap_or_else(|_| "{\"providers\":[]}".to_string());
        fs::create_dir_all(&self.user_data_dir)?;
        let path = self.metadata_path();
        fs::write(&path, format!("{text}\n"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    fn backend_err(e: StoreError) -> KeyVaultError {
        KeyVaultError::BackendUnavailable(e.to_string())
    }

    /// Simpan key (di-trim; panjang 8–512). Provider tak dikenal atau
    /// panjang tak valid → error. Backend mati → `BackendUnavailable`
    /// dan TIDAK ADA apa pun yang tertulis (fail closed).
    pub fn save_api_key(&self, provider: &str, api_key: &str) -> Result<(), KeyVaultError> {
        if !is_supported_provider(provider) {
            return Err(KeyVaultError::UnsupportedProvider(provider.to_string()));
        }
        let key = api_key.trim();
        let len = key.chars().count();
        if len < MIN_KEY_LEN || len > MAX_KEY_LEN {
            return Err(KeyVaultError::InvalidKeyLength);
        }
        self.store
            .set(KEYCHAIN_SERVICE, provider, key)
            .map_err(Self::backend_err)?;
        let mut set = self.read_configured();
        set.insert(provider.to_string());
        if let Err(e) = self.write_configured(&set) {
            // Best-effort rollback: jangan tinggalkan key yatim di keychain.
            let _ = self.store.delete(KEYCHAIN_SERVICE, provider);
            return Err(KeyVaultError::MetadataIo(e));
        }
        Ok(())
    }

    /// Ambil key. Provider tak dikenal / belum terkonfigurasi / entri
    /// keychain hilang → `Ok(None)`. Backend mati → `BackendUnavailable`.
    pub fn get_api_key(&self, provider: &str) -> Result<Option<String>, KeyVaultError> {
        if !is_supported_provider(provider) {
            return Ok(None);
        }
        if !self.read_configured().contains(provider) {
            return Ok(None);
        }
        self.store
            .get(KEYCHAIN_SERVICE, provider)
            .map_err(Self::backend_err)
    }

    /// Apakah provider terkonfigurasi — HANYA dari metadata, tanpa
    /// membaca plaintext key, dan tidak pernah error.
    pub fn has_api_key(&self, provider: &str) -> bool {
        is_supported_provider(provider) && self.read_configured().contains(provider)
    }

    /// Daftar provider terkonfigurasi, urutan `SUPPORTED_PROVIDERS`.
    pub fn list_configured_providers(&self) -> Vec<&'static str> {
        let set = self.read_configured();
        SUPPORTED_PROVIDERS
            .iter()
            .copied()
            .filter(|p| set.contains(*p))
            .collect()
    }

    /// Hapus key. Provider tak dikenal → no-op yang tetap menulis
    /// metadata (persis TS). Hapus keychain bersifat best-effort:
    /// kegagalannya diabaikan supaya delete tidak gagal hanya karena
    /// backend sedang mati (entri yatim di keychain tidak bisa dibaca
    /// lagi karena metadata sudah tidak mencatatnya).
    pub fn delete_api_key(&self, provider: &str) -> Result<(), KeyVaultError> {
        let mut set = self.read_configured();
        set.remove(provider);
        self.write_configured(&set)?;
        let _ = self.store.delete(KEYCHAIN_SERVICE, provider);
        Ok(())
    }
}

impl KeyVault<KeyringStore> {
    /// Konstruktor produksi: backend keychain OS asli.
    pub fn with_keyring(user_data_dir: impl Into<PathBuf>) -> Self {
        Self::new(KeyringStore, user_data_dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_user_data() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-core-keyvault-test-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn vault() -> (KeyVault<MemoryStore>, PathBuf) {
        let dir = temp_user_data();
        (KeyVault::new(MemoryStore::new(), dir.clone()), dir)
    }

    /// Store yang selalu gagal — simulasi backend OS yang mati.
    struct FailingStore;
    impl SecretStore for FailingStore {
        fn set(&self, _: &str, _: &str, _: &str) -> Result<(), StoreError> {
            Err(StoreError::Failed("test backend down".to_string()))
        }
        fn get(&self, _: &str, _: &str) -> Result<Option<String>, StoreError> {
            Err(StoreError::Failed("test backend down".to_string()))
        }
        fn delete(&self, _: &str, _: &str) -> Result<(), StoreError> {
            Err(StoreError::Failed("test backend down".to_string()))
        }
    }

    #[test]
    fn save_and_get_roundtrip_trims_whitespace() {
        let (v, dir) = vault();
        v.save_api_key("gemini", "  sk-12345678  ").unwrap();
        assert_eq!(v.get_api_key("gemini").unwrap().as_deref(), Some("sk-12345678"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_rejects_too_short_and_too_long() {
        let (v, dir) = vault();
        assert!(matches!(
            v.save_api_key("gemini", "1234567"),
            Err(KeyVaultError::InvalidKeyLength)
        ));
        assert!(matches!(
            v.save_api_key("gemini", &"x".repeat(513)),
            Err(KeyVaultError::InvalidKeyLength)
        ));
        // Hanya whitespace setelah trim → terlalu pendek.
        assert!(matches!(
            v.save_api_key("gemini", "        "),
            Err(KeyVaultError::InvalidKeyLength)
        ));
        assert!(!v.has_api_key("gemini"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_accepts_boundary_lengths() {
        let (v, dir) = vault();
        v.save_api_key("ollama", &"a".repeat(8)).unwrap();
        v.save_api_key("claude", &"b".repeat(512)).unwrap();
        assert_eq!(v.get_api_key("ollama").unwrap().unwrap().len(), 8);
        assert_eq!(v.get_api_key("claude").unwrap().unwrap().len(), 512);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_unknown_provider_is_rejected() {
        let (v, dir) = vault();
        assert!(matches!(
            v.save_api_key("openai", "sk-12345678"),
            Err(KeyVaultError::UnsupportedProvider(_))
        ));
        assert!(matches!(
            v.save_api_key("", "sk-12345678"),
            Err(KeyVaultError::UnsupportedProvider(_))
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_returns_none_for_unknown_or_missing_provider() {
        let (v, dir) = vault();
        assert_eq!(v.get_api_key("openai").unwrap(), None);
        assert_eq!(v.get_api_key("gemini").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn has_and_list_without_reading_plaintext() {
        let (v, dir) = vault();
        assert!(!v.has_api_key("gemini"));
        assert!(v.list_configured_providers().is_empty());
        v.save_api_key("ollama", "sk-12345678").unwrap();
        v.save_api_key("gemini", "sk-abcdefgh").unwrap();
        // Urutan list mengikuti SUPPORTED_PROVIDERS, bukan urutan simpan.
        assert_eq!(v.list_configured_providers(), vec!["gemini", "ollama"]);
        assert!(v.has_api_key("gemini"));
        assert!(v.has_api_key("ollama"));
        assert!(!v.has_api_key("claude"));
        assert!(!v.has_api_key("openai"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_removes_key_and_metadata() {
        let (v, dir) = vault();
        v.save_api_key("deepseek", "sk-12345678").unwrap();
        v.delete_api_key("deepseek").unwrap();
        assert_eq!(v.get_api_key("deepseek").unwrap(), None);
        assert!(!v.has_api_key("deepseek"));
        assert!(v.list_configured_providers().is_empty());
        // Delete provider yang tidak pernah ada = no-op yang sukses.
        v.delete_api_key("claude").unwrap();
        v.delete_api_key("openai").unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn overwrite_replaces_value() {
        let (v, dir) = vault();
        v.save_api_key("hackerone", "sk-aaaaaaaa").unwrap();
        v.save_api_key("hackerone", "sk-bbbbbbbb").unwrap();
        assert_eq!(v.get_api_key("hackerone").unwrap().as_deref(), Some("sk-bbbbbbbb"));
        assert_eq!(v.list_configured_providers(), vec!["hackerone"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_metadata_is_treated_as_empty() {
        let (v, dir) = vault();
        v.save_api_key("gemini", "sk-12345678").unwrap();
        fs::write(dir.join(METADATA_FILENAME), "{ rusak bukan json").unwrap();
        assert!(!v.has_api_key("gemini"));
        assert!(v.list_configured_providers().is_empty());
        assert_eq!(v.get_api_key("gemini").unwrap(), None);
        // Simpan ulang tetap jalan (metadata ditulis ulang).
        v.save_api_key("gemini", "sk-87654321").unwrap();
        assert_eq!(v.get_api_key("gemini").unwrap().as_deref(), Some("sk-87654321"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_after_metadata_deleted_returns_none() {
        // Metadata adalah sumber kebenaran soal "terkonfigurasi" —
        // seperti keys.enc.json yang corrupt di Electron.
        let (v, dir) = vault();
        v.save_api_key("gemini", "sk-12345678").unwrap();
        fs::remove_file(dir.join(METADATA_FILENAME)).unwrap();
        assert_eq!(v.get_api_key("gemini").unwrap(), None);
        assert!(!v.has_api_key("gemini"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backend_failure_fails_closed_without_plaintext() {
        let dir = temp_user_data();
        let v = KeyVault::new(FailingStore, dir.clone());
        let err = v.save_api_key("gemini", "sk-12345678").unwrap_err();
        assert!(
            matches!(err, KeyVaultError::BackendUnavailable(_)),
            "error harus BackendUnavailable, dapat: {err}"
        );
        // Tidak ada provider yang tercatat; tidak ada file metadata berisi key.
        assert!(v.list_configured_providers().is_empty());
        let meta = dir.join(METADATA_FILENAME);
        if meta.exists() {
            let content = fs::read_to_string(&meta).unwrap();
            assert!(!content.contains("sk-12345678"), "key bocor ke file metadata!");
        }
        // get juga gagal tertutup bila metadata mencatat provider
        // (di sini metadata kosong → None, tanpa menyentuh backend).
        assert_eq!(v.get_api_key("claude").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keyring_store_get_without_live_backend_is_typed_not_panic() {
        // Satu-satunya test yang menyentuh keychain OS asli: hanya get
        // untuk user yang pasti tidak ada. Di sandbox (tanpa Secret
        // Service) hasilnya Err bertipe BackendUnavailable; di mesin
        // dengan keychain hidup hasilnya Ok(None). Keduanya diterima —
        // yang diuji: tidak panic + error bertipe, bukan nilai persis.
        let store = KeyringStore;
        match store.get(KEYCHAIN_SERVICE, "__bountyswarm_t2_test__") {
            Ok(None) => {}
            Ok(Some(_)) => panic!("user test tidak boleh punya entri keychain"),
            Err(StoreError::Failed(_)) => {}
        }
    }

    #[test]
    #[cfg(unix)]
    fn metadata_file_is_written_mode_0600() {
        use std::os::unix::fs::PermissionsExt;
        let (v, dir) = vault();
        v.save_api_key("gemini", "sk-12345678").unwrap();
        let mode = fs::metadata(dir.join(METADATA_FILENAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "mode keys.json: {mode:o}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encryption_available_true_for_working_store() {
        // MemoryStore selalu menjawab → backend dianggap tersedia.
        assert!(encryption_available(&MemoryStore::new()));
    }

    #[test]
    fn encryption_available_false_for_dead_store() {
        // FailingStore selalu error → backend dianggap tidak tersedia.
        assert!(!encryption_available(&FailingStore));
    }

    #[test]
    fn encryption_available_keyring_probe_never_panics() {
        // Probe keychain OS asli: di sandbox (tanpa Secret Service)
        // hasilnya false; di mesin dengan keychain hidup hasilnya true.
        // Yang diuji: tidak panic + hasil boolean, bukan nilai persis.
        let _ = encryption_available(&KeyringStore);
    }
}
