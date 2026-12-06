//! Command Tauri — Fase T3 (settings + KeyVault), T7 (pipeline + stores),
//! T8 (dialog file, HackerOne, update, notifikasi OS).
//!
//! Thin wrapper di atas `bountyswarm-core`: TIDAK ADA logika validasi
//! atau penyimpanan yang diduplikasi di sini. Semua aturan (provider
//! dikenal, panjang key, settings toleran, audit, redact) tinggal di
//! core; modul ini hanya menerjemahkan argumen JSON ↔ tipe core dan
//! memetakan error ke `CommandError` `{code, message, params?}`.
//!
//! Kode error memakai NAMA YANG SAMA dengan katalog Electron
//! (`src/i18n/errors.ts`) supaya bridge frontend bisa menerjemahkannya
//! dengan `errorMessage()` yang sudah ada. Untuk error yang tidak punya
//! kode di katalog (mis. kegagalan keychain), `code` memakai nama
//! `keyvault.*`/`settings.*` dan `message` membawa pesan yang bisa
//! dibaca — bridge memakai `message` apa adanya bila kodenya tidak
//! dikenal katalog.
//!
//! JANGAN klaim command ini teruji end-to-end: app crate tidak bisa
//! di-`cargo check` di sandbox (gdk-sys, batasan T1). Pembuktian hidup
//! butuh run Tauri sungguhan di mesin Bos (Windows).
//!
//! State dipegang sebagai `Arc<AppState>` (bukan `AppState` langsung)
//! supaya command async bisa memindahkannya ke `spawn_blocking` —
//! pipeline core sinkron dan tidak boleh memblokir runtime async Tauri.

use bountyswarm_core::audit::{audit, AuditEvent};
use bountyswarm_core::mcp::approvals::ApprovalStore;
use bountyswarm_core::mcp::server::McpServerHandle;
use bountyswarm_core::pipeline::PipelineRunner;
use bountyswarm_core::scope::ScopeFile;
use bountyswarm_core::settings::{default_settings, load_settings, AppSettings};
use bountyswarm_core::stores::schedules::{load_schedules, Schedule};
use bountyswarm_core::stores::scope::load_scope;
use bountyswarm_core::tools::ToolError;
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri_plugin_updater::Update;

use self::update_cmds::UpdateState;

pub mod approval;
pub mod files_cmds;
pub mod hackerone_cmds;
pub mod keyvault;
pub mod notifications;
pub mod pipeline_cmds;
pub mod settings;
pub mod stores_cmds;
pub mod templates_cmds;
pub mod texts;
pub mod update_cmds;

/// Status agen — port `agentStatus` di `electron/main.ts`. Nilai
/// `'idle' | 'working' | 'waiting-approval' | 'done'`, sama dengan
/// `AgentStatus` di `electron/preload.ts`.
#[derive(Debug, Clone, Serialize)]
pub struct AgentStatusMap {
    pub planner: String,
    pub executor: String,
    pub analyst: String,
    pub reporter: String,
}

impl Default for AgentStatusMap {
    fn default() -> Self {
        AgentStatusMap {
            planner: "idle".to_string(),
            executor: "idle".to_string(),
            analyst: "idle".to_string(),
            reporter: "idle".to_string(),
        }
    }
}

/// Persetujuan yang sedang menunggu jawaban Bos — port `PendingApproval`
/// di `electron/main.ts`. `sender` dipakai command `resolve_approval`
/// untuk menjawab; `UiApprovalRequester` menunggu di sisi lain channel.
pub struct PendingApproval {
    pub request_id: String,
    pub sender: std::sync::mpsc::Sender<bool>,
}

/// State aplikasi yang dipegang Tauri (`tauri::State`).
///
/// - `user_data_dir`: direktori data aplikasi (Tauri `app_data_dir`,
///   setara `app.getPath('userData')` di Electron).
/// - `settings`: salinan AppSettings in-memory, seperti `appSettings`
///   module-level di `electron/main.ts`.
/// - `language`: bahasa aktif ('id' | 'en'), seperti `currentLang` di
///   Electron — diperbarui setiap `save_settings` berhasil.
/// - `mcp_url`: URL server MCP lokal (kosong sebelum server jalan —
///   port `mcpUrl` di Electron).
/// - `mcp_bearer_token`: token Bearer acak per-launch, HANYA di memori
///   (port `MCP_BEARER_TOKEN` di Electron).
/// - `approval_store`: ApprovalStore yang dipakai BERSAMA server MCP
///   (satu instance, seperti Electron).
/// - `pipeline_runner`: guard single-flight pipeline (port
///   `pipelineRunning` di Electron).
/// - `schedules`: daftar jadwal in-memory (port `schedules` di Electron).
/// - `scope`: file scope in-memory (port `scopeFile` di Electron).
/// - `agent_status`: status 4 agen (port `agentStatus` di Electron).
/// - `pending_approval`: dialog persetujuan yang sedang tampil (port
///   `pendingApproval` di Electron).
/// - `mcp_server`: handle server MCP — disimpan di sini supaya hidup
///   selama aplikasi berjalan (drop → server berhenti).
/// - `templates_updating`: single-flight unduh template Nuclei (port
///   `templatesUpdating` di Electron — T8).
/// - `update_state`: status pembaruan aplikasi (port `updateState` di
///   Electron — T8); `current_version` diisi `.setup()` dari
///   `package_info`.
/// - `pending_update`: update yang diumumkan `check_for_updates`
///   (dipakai `download_update` / `install_update` — T8).
/// - `downloaded_update_bytes`: paket update yang sudah diunduh +
///   terverifikasi tanda tangannya (dipakai `install_update` — T8).
pub struct AppState {
    pub user_data_dir: PathBuf,
    pub settings: Mutex<AppSettings>,
    pub language: Mutex<String>,
    pub mcp_url: Mutex<String>,
    pub mcp_bearer_token: String,
    pub approval_store: Arc<Mutex<ApprovalStore>>,
    pub pipeline_runner: PipelineRunner,
    pub schedules: Mutex<Vec<Schedule>>,
    pub scope: Mutex<ScopeFile>,
    pub agent_status: Mutex<AgentStatusMap>,
    pub pending_approval: Mutex<Option<PendingApproval>>,
    pub mcp_server: Mutex<Option<McpServerHandle>>,
    pub templates_updating: Mutex<bool>,
    pub update_state: Mutex<UpdateState>,
    pub pending_update: Mutex<Option<Update>>,
    pub downloaded_update_bytes: Mutex<Option<Vec<u8>>>,
}

impl AppState {
    /// Muat settings + scope + schedules dari disk; bila gagal, pakai
    /// default dan catat di audit — persis perilaku startup Electron.
    /// Token bearer MCP digenerate di sini (32 byte acak hex, memori
    /// saja — tidak pernah ditulis ke disk).
    pub fn new(user_data_dir: PathBuf) -> Self {
        let settings = match load_settings(&user_data_dir) {
            Ok(s) => s,
            Err(e) => {
                audit(
                    &user_data_dir,
                    AuditEvent::Error,
                    &json!({ "event": "settings.load_failed", "error": e.to_string() }),
                );
                default_settings()
            }
        };
        let language = settings.language.clone();
        let scope = match load_scope(&user_data_dir) {
            Ok(s) => s,
            Err(e) => {
                audit(
                    &user_data_dir,
                    AuditEvent::Error,
                    &json!({ "event": "scope.load_failed", "error": e.to_string() }),
                );
                ScopeFile {
                    programs: Vec::new(),
                }
            }
        };
        let schedules = match load_schedules(&user_data_dir) {
            Ok(s) => s,
            Err(e) => {
                audit(
                    &user_data_dir,
                    AuditEvent::ScheduleLoadFailed,
                    &json!({ "error": e.to_string() }),
                );
                Vec::new()
            }
        };
        Self {
            user_data_dir,
            settings: Mutex::new(settings),
            language: Mutex::new(language),
            mcp_url: Mutex::new(String::new()),
            mcp_bearer_token: random_hex_token(),
            approval_store: Arc::new(Mutex::new(ApprovalStore::new())),
            pipeline_runner: PipelineRunner::new(),
            schedules: Mutex::new(schedules),
            scope: Mutex::new(scope),
            agent_status: Mutex::new(AgentStatusMap::default()),
            pending_approval: Mutex::new(None),
            mcp_server: Mutex::new(None),
            templates_updating: Mutex::new(false),
            update_state: Mutex::new(UpdateState::initial(String::new())),
            pending_update: Mutex::new(None),
            downloaded_update_bytes: Mutex::new(None),
        }
    }
}

/// Token acak 32 byte hex — dipakai bearer MCP per-launch dan requestId
/// persetujuan (port `randomBytes(32).toString('hex')` /
/// `randomUUID()` di Electron; bentuknya tidak penting, yang penting
/// unik + tidak bisa ditebak).
pub fn random_hex_token() -> String {
    let bytes: [u8; 32] = rand::random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Error command yang bisa di-serialize ke frontend.
///
/// `code` = nama kode katalog Electron bila ada (mis. `provider.unknown`,
/// `settings.invalidJson`); `message` = pesan yang bisa dibaca (dipakai
/// bridge bila kode tidak dikenal katalog); `params` = params `{...}`
/// untuk interpolasi `errorMessage()` (mis. `{detail}` untuk
/// `settings.unreadable`).
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<serde_json::Value>,
}

impl CommandError {
    /// Error dengan kode katalog Electron + pesan yang bisa dibaca.
    pub fn coded(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: None,
        }
    }

    /// Seperti `coded`, ditambah params untuk interpolasi.
    pub fn coded_params(code: &str, message: impl Into<String>, params: serde_json::Value) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: Some(params),
        }
    }

    /// Error tanpa kode katalog: `code` memakai nama `keyvault.*` /
    /// `settings.*`, pesan apa adanya. Bridge menampilkan `message`.
    pub fn raw(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            params: None,
        }
    }
}

/// Petakan ToolError core → CommandError (kode + params dipertahankan
/// supaya bridge bisa menerjemahkan via katalog errors.ts).
pub fn map_tool_error(e: ToolError) -> CommandError {
    let message = e.to_string();
    if e.params.is_empty() {
        CommandError::coded(&e.code, message)
    } else {
        let params = e
            .params
            .iter()
            .fold(serde_json::Map::new(), |mut m, (k, v)| {
                m.insert(k.clone(), serde_json::Value::String(v.clone()));
                m
            });
        CommandError::coded_params(&e.code, message, serde_json::Value::Object(params))
    }
}

/// Ambil kunci Mutex tanpa panic bila mutex pernah ter-poison
/// (tidak mungkin terjadi di sini — lock hanya dipegang sebentar —
/// tapi command tidak boleh crash karena itu).
pub fn lock_or_recover<'a, T>(m: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Epoch milidetik sekarang — port `Date.now()` di TS.
pub fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
