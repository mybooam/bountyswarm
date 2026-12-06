//! Store scope program — port `electron/scopeStore.ts`.
//!
//! File `<userData>/scope.json`, mode 0600. Isi divalidasi
//! `validate_scope_file` setiap kali dibaca/disimpan; file hilang →
//! scope kosong; file rusak → `scope.unreadable` (bukan crash).

use crate::scope::{validate_scope_file, ScopeFile};
use crate::tools::ToolError;
use std::fs;
use std::path::{Path, PathBuf};

pub fn scope_file_path(user_data_dir: &Path) -> PathBuf {
    user_data_dir.join("scope.json")
}

/// Muat scope dari disk. File hilang → `{programs: []}`.
pub fn load_scope(user_data_dir: &Path) -> Result<ScopeFile, ToolError> {
    match fs::read_to_string(scope_file_path(user_data_dir)) {
        Ok(raw) => {
            let parsed: serde_json::Value = serde_json::from_str(&raw)
                .map_err(|e| ToolError::with("scope.unreadable", "detail", e.to_string()))?;
            validate_scope_file(&parsed)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ScopeFile {
            programs: Vec::new(),
        }),
        Err(e) => Err(ToolError::with("scope.unreadable", "detail", e.to_string())),
    }
}

/// Validasi + simpan scope ke disk (JSON pretty + newline, mode 0600).
pub fn save_scope(user_data_dir: &Path, input: &serde_json::Value) -> Result<ScopeFile, ToolError> {
    let scope = validate_scope_file(input)?;
    let contents = serde_json::to_string_pretty(&scope)
        .map_err(|e| ToolError::with("scope.unreadable", "detail", e.to_string()))?
        + "\n";
    super::write_file_0600(&scope_file_path(user_data_dir), &contents)
        .map_err(|e| ToolError::with("scope.saveFailed", "detail", e.to_string()))?;
    Ok(scope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn tmpdir() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir =
            std::env::temp_dir().join(format!("bountyswarm-t7-scope-{n}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_scope() -> serde_json::Value {
        json!({
            "programs": [
                {"handle": "acme", "domains": ["example.com", "*.example.com"], "tools": ["nmap", "nuclei"]}
            ]
        })
    }

    #[test]
    fn load_missing_file_returns_empty_scope() {
        let dir = tmpdir();
        assert_eq!(load_scope(&dir).unwrap().programs.len(), 0);
    }

    #[test]
    fn save_then_load_roundtrip() {
        let dir = tmpdir();
        let saved = save_scope(&dir, &sample_scope()).unwrap();
        assert_eq!(saved.programs[0].handle, "acme");
        let loaded = load_scope(&dir).unwrap();
        assert_eq!(loaded, saved);
    }

    #[test]
    fn saved_file_is_mode_0600() {
        let dir = tmpdir();
        save_scope(&dir, &sample_scope()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(scope_file_path(&dir))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn load_corrupt_json_is_unreadable() {
        let dir = tmpdir();
        fs::write(scope_file_path(&dir), "{ bukan json").unwrap();
        assert_eq!(load_scope(&dir).unwrap_err().code, "scope.unreadable");
    }

    #[test]
    fn load_invalid_scope_returns_validator_code() {
        let dir = tmpdir();
        fs::write(scope_file_path(&dir), r#"{"programs": "bukan-array"}"#).unwrap();
        assert_eq!(load_scope(&dir).unwrap_err().code, "scope.programsNotArray");
    }

    #[test]
    fn save_invalid_scope_rejected_and_file_untouched() {
        let dir = tmpdir();
        save_scope(&dir, &sample_scope()).unwrap();
        let err = save_scope(
            &dir,
            &json!({"programs": [{"handle": "X", "domains": [], "tools": []}]}),
        )
        .unwrap_err();
        assert_eq!(err.code, "scope.invalidHandle");
        // File lama tetap utuh.
        assert_eq!(load_scope(&dir).unwrap().programs.len(), 1);
    }

    #[test]
    fn saved_file_ends_with_newline_and_parses_back() {
        // Paritas TS: JSON pretty + newline di akhir.
        let dir = tmpdir();
        save_scope(&dir, &sample_scope()).unwrap();
        let raw = fs::read_to_string(scope_file_path(&dir)).unwrap();
        assert!(raw.ends_with('\n'));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&raw).unwrap(),
            sample_scope()
        );
    }
}
