//! Stores file — port `electron/scopeStore.ts`,
//! `electron/schedulesStore.ts`, dan `electron/scanHistory.ts` (Fase T7).
//!
//! File tinggal di `<userData>` dengan mode 0600 (Unix), sama seperti
//! Electron. Semantik file hilang / JSON rusak / validasi mengikuti TS:
//! - file hilang → default kosong (BUKAN error);
//! - JSON rusak → kode error `*.invalidJson` / `scope.unreadable`;
//! - isi tidak valid → kode validator yang sama.
//!
//! Semua fungsi di sini sinkron (std::fs) dan diuji dengan direktori
//! sementara unik — tidak pernah menyentuh `<userData>` sungguhan.

pub mod history;
pub mod schedules;
pub mod scope;

use std::fs;
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

/// Tulis file dengan mode 0600 (Unix) — sama dengan TS
/// (`writeFile(..., { mode: 0o600 })` + `chmod 0600`). Direktori induk
/// dibuat bila belum ada (port `mkdir(..., { recursive: true })`).
pub fn write_file_0600(path: &Path, contents: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(path, contents)?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}
