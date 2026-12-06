//! BountySwarm core — logika murni Rust (migrasi Tauri T2).
//!
//! Modul ini TIDAK bergantung pada `tauri` supaya `cargo test` bisa jalan
//! di sandbox (app crate butuh gdk-sys yang tidak ada di sini).
//! Port setia dari modul Electron/TS:
//! - `keyvault`: KeyVault (`src/security/keyVault.ts`) — via OS keychain.
//! - `audit`: audit log (`src/security/auditLog.ts`).
//! - `settings`: pengaturan aplikasi (`electron/settingsStore.ts`).
//! - `validators`: validator murni (`src/ui/panelThemes.ts`,
//!   `src/ui/accentColors.ts`, `src/ui/fontSize.ts`,
//!   `src/ui/highContrast.ts`, `src/i18n/strings.ts`).
//! - `llm`: provider LLM + router + generateText (`src/llm/`).
//! - `agents`: tim 4-agen + crew (`src/agents/`).
//! - `validate`: `isAllowedTarget` (`src/security/validate.ts`).
//! - `stores`: file scope/schedules/history (`electron/*Store.ts`,
//!   `electron/scanHistory.ts`, `src/schedules/`, `src/history/`).

pub mod agents;
pub mod audit;
pub mod audit_export;
pub mod backup;
pub mod csv_export;
pub mod hackerone;
pub mod keyvault;
pub mod llm;
pub mod mcp;
pub mod pdf;
pub mod pipeline;
pub mod scope;
pub mod settings;
pub mod stores;
#[cfg(test)]
pub mod test_support;
pub mod theme_file;
pub mod tools;
pub mod validate;
pub mod validators;
