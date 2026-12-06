//! MCP Server lokal — JSON-RPC 2.0 di atas HTTP, port
//! `electron/mcp/server.ts`.
//!
//! Subset MCP yang cukup untuk tools: `initialize`, `tools/list`,
//! `tools/call`. Server ditulis di atas `tiny_http` (sinkron, pure Rust).
//!
//! Keamanan (sama seperti TS, jangan dilonggarkan):
//! - Bind HANYA 127.0.0.1, port ephemeral (0) — tidak pernah 0.0.0.0.
//! - Setiap request wajib `Authorization: Bearer <token>` (token acak
//!   per-launch dari app crate, hanya di memori). Tanpa itu: HTTP 401.
//! - `tools/call` wajib menyertakan `approvalToken` sekali pakai —
//!   diverifikasi SEBELUM tool jalan. Tanpa itu / token bekas / tidak
//!   cocok: JSON-RPC -32602, tool TIDAK jalan.
//! - Token TIDAK PERNAH ditulis ke log/audit — server ini tidak memanggil
//!   audit sama sekali.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde_json::json;
use tiny_http::{Header, Method, Response, Server};

use super::approvals::ApprovalStore;
use crate::tools::nmap::validate_nmap_args;
use crate::tools::nuclei::validate_nuclei_args;
use crate::tools::runners::{run_nmap_default, run_nuclei_default, run_sqlmap_default};
use crate::tools::sqlmap::validate_sqlmap_args;
use crate::tools::{ToolError, NMAP_TIMEOUT, NUCLEI_TIMEOUT, SQLMAP_TIMEOUT};

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const MCP_SERVER_NAME: &str = "bountyswarm-mcp";
pub const MCP_SERVER_VERSION: &str = "0.5.0";
pub const MAX_BODY_BYTES: usize = 1024 * 1024;

/// Deskripsi + inputSchema tiap tool — disalin verbatim dari server.ts
/// (dipakai `tools/list` dan diverifikasi test).
fn tool_description(name: &str) -> &'static str {
    match name {
        "run_nmap" => "Pindai port TCP target dengan nmap (connect scan). Hanya jalan setelah persetujuan Bos (approvalToken wajib).",
        "run_nuclei" => "Pindai kerentanan web dengan Nuclei (template YAML). Hanya jalan setelah persetujuan Bos (approvalToken wajib).",
        "run_sqlmap" => "Uji SQL injection parameter GET dengan sqlmap (level/risk 1, --batch). Hanya jalan setelah persetujuan Bos (approvalToken wajib).",
        _ => "",
    }
}

fn tool_input_schema(name: &str) -> serde_json::Value {
    match name {
        "run_nmap" => json!({
            "type": "object",
            "properties": {
                "target": { "type": "string", "description": "Hostname atau localhost" },
                "ports": { "type": "string", "description": "Contoh: 80,443 atau 1-1024 (default 1-1024, maks 2048 port)" },
                "serviceScan": { "type": "boolean", "description": "Aktifkan -sV (default true)" },
                "approvalToken": { "type": "string", "description": "Token persetujuan sekali pakai dari main process" }
            },
            "required": ["target", "approvalToken"]
        }),
        "run_nuclei" => json!({
            "type": "object",
            "properties": {
                "targetUrl": { "type": "string", "description": "URL http(s) target, contoh: http://localhost:8080" },
                "templates": { "type": "string", "description": "Template Nuclei, contoh: http/technologies atau path .yaml absolut (default http/technologies)" },
                "severity": { "type": "string", "description": "Filter severity: critical,high,medium,low,info (opsional)" },
                "approvalToken": { "type": "string", "description": "Token persetujuan sekali pakai dari main process" }
            },
            "required": ["targetUrl", "approvalToken"]
        }),
        "run_sqlmap" => json!({
            "type": "object",
            "properties": {
                "targetUrl": { "type": "string", "description": "URL http(s) dengan parameter GET, contoh: http://localhost:8080/cari?q=1" },
                "approvalToken": { "type": "string", "description": "Token persetujuan sekali pakai dari main process" }
            },
            "required": ["targetUrl", "approvalToken"]
        }),
        _ => json!({}),
    }
}

pub const TOOL_NAMES: [&str; 3] = ["run_nmap", "run_nuclei", "run_sqlmap"];

/// Validasi argumen mentah -> argumen terikat (yang dipakai approval +
/// runner). Mengembalikan JSON object ternormalisasi — bentuknya SAMA
/// dengan yang dipakai pipeline saat menerbitkan token, supaya hash
/// approval selalu cocok.
fn validate_tool_args(name: &str, args: &serde_json::Value) -> Result<serde_json::Value, ToolError> {
    match name {
        "run_nmap" => {
            let a = validate_nmap_args(args)?;
            Ok(serde_json::to_value(a).unwrap_or(serde_json::Value::Null))
        }
        "run_nuclei" => {
            let a = validate_nuclei_args(args)?;
            Ok(serde_json::to_value(a).unwrap_or(serde_json::Value::Null))
        }
        "run_sqlmap" => {
            let a = validate_sqlmap_args(args)?;
            Ok(serde_json::to_value(a).unwrap_or(serde_json::Value::Null))
        }
        _ => Err(ToolError::new("mcp.unknownTool")),
    }
}

/// Target untuk binding approval (host/URL) dari argumen terikat.
fn target_of(name: &str, bound: &serde_json::Value) -> String {
    match name {
        "run_nmap" => bound
            .get("target")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        _ => bound
            .get("targetUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    }
}

/// Runner default — memanggil runner T5 (biner sungguhan). Di test,
/// runner diganti stub lewat `McpServerOptions::run_tool`.
fn default_run_tool(name: &str, args: &serde_json::Value) -> Result<serde_json::Value, ToolError> {
    let result = match name {
        "run_nmap" => serde_json::to_value(run_nmap_default(args)?),
        "run_nuclei" => serde_json::to_value(run_nuclei_default(args)?),
        "run_sqlmap" => serde_json::to_value(run_sqlmap_default(args)?),
        _ => return Err(ToolError::new("mcp.unknownTool")),
    };
    result.map_err(|_| ToolError::new("mcp.nonJson"))
}

pub type RunToolFn =
    dyn Fn(&str, &serde_json::Value) -> Result<serde_json::Value, ToolError> + Send + Sync;

struct ServerState {
    bearer_token: String,
    approvals: Arc<Mutex<ApprovalStore>>,
    run_tool: Arc<RunToolFn>,
}

pub struct McpServerOptions {
    pub bearer_token: String,
    pub approvals: Arc<Mutex<ApprovalStore>>,
    /// Di-inject di test supaya tidak menjalankan tool sungguhan.
    pub run_tool: Option<Arc<RunToolFn>>,
}

/// Handle server yang sedang jalan — `stop()` menghentikan loop accept
/// dan menunggu thread-nya selesai.
pub struct McpServerHandle {
    port: u16,
    url: String,
    shutdown: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl McpServerHandle {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn stop(mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for McpServerHandle {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }
}

/// Bandingkan Bearer token dengan waktu konstan (setara `timingSafeEqual`
/// di TS) — panjang harus sama dulu.
fn bearer_matches(header_value: &str, expected: &str) -> bool {
    let Some(given) = header_value.strip_prefix("Bearer ") else {
        return false;
    };
    if given.len() != expected.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (a, b) in given.bytes().zip(expected.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn is_authorized(request: &tiny_http::Request, bearer_token: &str) -> bool {
    for header in request.headers() {
        if header.field.equiv("authorization") {
            return bearer_matches(header.value.as_str(), bearer_token);
        }
    }
    false
}

fn json_response(status: u16, body: &serde_json::Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let text = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    Response::from_string(text)
        .with_status_code(status)
        .with_header(
            Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..])
                .expect("header Content-Type valid"),
        )
}

fn rpc_ok(id: &serde_json::Value, result: serde_json::Value) -> serde_json::Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_err(
    id: &serde_json::Value,
    code: i64,
    message: &str,
    data: Option<serde_json::Value>,
) -> serde_json::Value {
    let mut error = json!({ "code": code, "message": message });
    if let Some(d) = data {
        error
            .as_object_mut()
            .expect("error adalah object")
            .insert("data".to_string(), d);
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

fn params_to_object(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
    value
        .get("params")
        .and_then(|p| p.as_object())
        .cloned()
        .unwrap_or_default()
}

fn handle_rpc(req: &serde_json::Value, state: &ServerState) -> serde_json::Value {
    let id = req.get("id").cloned().unwrap_or(serde_json::Value::Null);
    let method = req.get("method").and_then(|m| m.as_str());
    if req.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") || method.is_none() {
        return rpc_err(&id, -32600, "Invalid Request: butuh jsonrpc 2.0 + method.", None);
    }
    let method = method.expect("method adalah string");
    match method {
        "initialize" => rpc_ok(
            &id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": MCP_SERVER_NAME, "version": MCP_SERVER_VERSION }
            }),
        ),
        "tools/list" => rpc_ok(
            &id,
            json!({
                "tools": TOOL_NAMES.iter().map(|name| json!({
                    "name": name,
                    "description": tool_description(name),
                    "inputSchema": tool_input_schema(name),
                })).collect::<Vec<_>>()
            }),
        ),
        "tools/call" => {
            let params = params_to_object(req);
            let tool_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !TOOL_NAMES.contains(&tool_name.as_str()) {
                return rpc_err(&id, -32602, &format!("Tool tidak dikenal: {tool_name}."), None);
            }
            let raw_args = params
                .get("arguments")
                .cloned()
                .unwrap_or(json!({}));
            let raw_obj = match raw_args.as_object() {
                Some(o) => o.clone(),
                None => serde_json::Map::new(),
            };
            let approval_token = raw_obj
                .get("approvalToken")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if approval_token.is_empty() {
                return rpc_err(
                    &id,
                    -32602,
                    &format!("tools/call {tool_name} wajib menyertakan approvalToken."),
                    None,
                );
            }
            // Validasi argumen (tanpa approvalToken) -> argumen terikat.
            let mut tool_args = raw_obj.clone();
            tool_args.remove("approvalToken");
            let bound = match validate_tool_args(&tool_name, &serde_json::Value::Object(tool_args)) {
                Ok(b) => b,
                Err(e) => {
                    let mut params = serde_json::Map::new();
                    params.insert(
                        "errorCode".to_string(),
                        serde_json::Value::String(e.code.clone()),
                    );
                    let mut pmap = serde_json::Map::new();
                    for (k, v) in &e.params {
                        pmap.insert(k.clone(), serde_json::Value::String(v.clone()));
                    }
                    params.insert("params".to_string(), serde_json::Value::Object(pmap));
                    return rpc_err(&id, -32602, &e.to_string(), Some(serde_json::Value::Object(params)));
                }
            };
            let target = target_of(&tool_name, &bound);
            let verified = {
                let mut store = state.approvals.lock().unwrap_or_else(|p| p.into_inner());
                store.verify(&approval_token, &tool_name, &target, &bound)
            };
            if !verified {
                return rpc_err(
                    &id,
                    -32602,
                    "approvalToken tidak valid, sudah dipakai, kedaluwarsa, atau tidak cocok dengan tool/target/args ini. Tool TIDAK dijalankan.",
                    None,
                );
            }
            match (state.run_tool)(&tool_name, &bound) {
                Ok(result) => rpc_ok(
                    &id,
                    json!({ "content": [{ "type": "text", "text": serde_json::to_string(&result).unwrap_or_default() }] }),
                ),
                Err(e) => {
                    let mut pmap = serde_json::Map::new();
                    for (k, v) in &e.params {
                        pmap.insert(k.clone(), serde_json::Value::String(v.clone()));
                    }
                    rpc_ok(
                        &id,
                        json!({
                            "content": [{ "type": "text", "text": serde_json::to_string(&json!({
                                "error": e.to_string(),
                                "code": e.code,
                                "params": pmap,
                            })).unwrap_or_default() }],
                            "isError": true,
                        }),
                    )
                }
            }
        }
        _ => rpc_err(&id, -32601, &format!("Method tidak dikenal: {method}."), None),
    }
}

fn handle_request(mut request: tiny_http::Request, state: Arc<ServerState>) {
    // Hanya POST /mcp — selain itu 404 (tanpa cek Bearer dulu, sama
    // seperti TS).
    if *request.method() != Method::Post || request.url() != "/mcp" {
        let _ = request.respond(json_response(
            404,
            &json!({ "error": "Not found. MCP endpoint: POST /mcp." }),
        ));
        return;
    }
    if !is_authorized(&request, &state.bearer_token) {
        let _ = request.respond(json_response(
            401,
            &json!({ "error": "Unauthorized: Bearer token wajib." }),
        ));
        return;
    }
    // Baca body — maks 1 MB. tiny_http TIDAK punya API "destroy
    // connection" seperti `req.destroy()` di server.ts (Drop Request
    // malah mengirim 500 kosong), jadi body yang terlalu besar ditolak
    // eksplisit dengan 413. Body TIDAK PERNAH di-parse dan tool TIDAK
    // PERNAH jalan — invarian keamanannya sama; hanya bentuk
    // penolakannya yang berbeda (413, bukan koneksi putus).
    // Penyimpangan ini didokumentasikan.
    let mut body: Vec<u8> = Vec::new();
    let mut too_big = false;
    {
        let reader = request.as_reader();
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    body.extend_from_slice(&buf[..n]);
                    if body.len() > MAX_BODY_BYTES {
                        too_big = true;
                        break;
                    }
                }
                Err(_) => return, // Drop Request -> 500 (error transport)
            }
        }
    }
    if too_big {
        let _ = request.respond(json_response(
            413,
            &rpc_err(
                &serde_json::Value::Null,
                -32700,
                "Parse error: body melebihi batas 1 MB.",
                None,
            ),
        ));
        return;
    }
    let parsed: Result<serde_json::Value, _> = serde_json::from_slice(&body);
    let response_body = match parsed {
        Ok(v) => handle_rpc(&v, &state),
        Err(_) => rpc_err(
            &serde_json::Value::Null,
            -32700,
            "Parse error: body bukan JSON.",
            None,
        ),
    };
    let _ = request.respond(json_response(200, &response_body));
}

/// Jalankan server MCP di 127.0.0.1:0 (port ephemeral). Mengembalikan
/// handle dengan port + URL; panggil `stop()` untuk berhenti bersih.
///
/// Timeout runner (120/180/300 dtk) ditegakkan di lapisan runner T5,
/// bukan di server — server hanya meneruskan pemanggilan.
pub fn start_mcp_server(opts: McpServerOptions) -> Result<McpServerHandle, std::io::Error> {
    let run_tool: Arc<RunToolFn> = match opts.run_tool {
        Some(f) => f,
        None => Arc::new(|name, args| default_run_tool(name, args)),
    };
    let state = Arc::new(ServerState {
        bearer_token: opts.bearer_token,
        approvals: opts.approvals,
        run_tool,
    });
    let server = Server::http("127.0.0.1:0")
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
    let addr = server.server_addr();
    // `to_ip()` menangani kedua varian `ListenAddr` (IP di semua
    // platform, Unix hanya di cfg(unix)) — match langsung pada
    // varian `IP` + arm `_` memicu warning unreachable di Windows,
    // karena di sana varian Unix tidak ada.
    let port = match addr.to_ip() {
        Some(socket) => socket.port(),
        None => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                "alamat listen bukan IP",
            ))
        }
    };
    let url = format!("http://127.0.0.1:{port}/mcp");
    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_flag = Arc::clone(&shutdown);
    let thread = thread::spawn(move || {
        loop {
            if shutdown_flag.load(Ordering::SeqCst) {
                break;
            }
            match server.recv_timeout(Duration::from_millis(50)) {
                Ok(Some(request)) => {
                    let state = Arc::clone(&state);
                    // Satu thread per request (tool bisa jalan menit-an).
                    thread::spawn(move || handle_request(request, state));
                }
                Ok(None) => continue, // timeout — cek flag shutdown
                Err(_) => break,      // server ditutup
            }
        }
    });
    Ok(McpServerHandle {
        port,
        url,
        shutdown,
        thread: Some(thread),
    })
}

/// Timeout per tool — dipakai lapisan atas (runner T5) dan diverifikasi
/// test: nmap 120 dtk, nuclei 180 dtk, sqlmap 300 dtk.
#[allow(dead_code)]
pub fn tool_timeout(name: &str) -> Option<Duration> {
    match name {
        "run_nmap" => Some(NMAP_TIMEOUT),
        "run_nuclei" => Some(NUCLEI_TIMEOUT),
        "run_sqlmap" => Some(SQLMAP_TIMEOUT),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn test_state() -> Arc<ServerState> {
        Arc::new(ServerState {
            bearer_token: "token-rahasia".to_string(),
            approvals: Arc::new(Mutex::new(ApprovalStore::new())),
            run_tool: Arc::new(|_, _| Ok(json!({"ok": true}))),
        })
    }

    #[test]
    fn bearer_matches_constant_time_semantics() {
        assert!(bearer_matches("Bearer abc123", "abc123"));
        assert!(!bearer_matches("Bearer abc123", "abc124"));
        assert!(!bearer_matches("Bearer abc12", "abc123")); // panjang beda
        assert!(!bearer_matches("abc123", "abc123")); // tanpa prefix
        assert!(!bearer_matches("bearer abc123", "abc123")); // prefix case-sensitive
    }

    #[test]
    fn rpc_invalid_request() {
        let state = test_state();
        let r = handle_rpc(&json!({"id": 1}), &state);
        assert_eq!(r["error"]["code"], -32600);
        let r = handle_rpc(&json!({"jsonrpc": "1.0", "id": 1, "method": "initialize"}), &state);
        assert_eq!(r["error"]["code"], -32600);
        let r = handle_rpc(&json!({"jsonrpc": "2.0", "id": 1, "method": 42}), &state);
        assert_eq!(r["error"]["code"], -32600);
    }

    #[test]
    fn rpc_initialize_and_list() {
        let state = test_state();
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": "x", "method": "initialize"}),
            &state,
        );
        assert_eq!(r["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(r["result"]["serverInfo"]["name"], "bountyswarm-mcp");
        assert_eq!(r["result"]["serverInfo"]["version"], "0.5.0");
        assert_eq!(r["id"], "x");
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
            &state,
        );
        let tools = r["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 3);
        assert_eq!(tools[0]["name"], "run_nmap");
        assert_eq!(tools[1]["name"], "run_nuclei");
        assert_eq!(tools[2]["name"], "run_sqlmap");
    }

    #[test]
    fn rpc_unknown_method() {
        let state = test_state();
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/bogus"}),
            &state,
        );
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn rpc_call_requires_approval_token() {
        let state = test_state();
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "run_nmap", "arguments": {"target": "localhost"}}}),
            &state,
        );
        assert_eq!(r["error"]["code"], -32602);
        // Tool tak dikenal juga -32602.
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "run_zap", "arguments": {"approvalToken": "x"}}}),
            &state,
        );
        assert_eq!(r["error"]["code"], -32602);
    }

    #[test]
    fn rpc_call_validates_args_with_error_code() {
        let state = test_state();
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "run_nmap", "arguments": {"target": "exa mple.com", "approvalToken": "tok"}}}),
            &state,
        );
        assert_eq!(r["error"]["code"], -32602);
        assert_eq!(r["error"]["data"]["errorCode"], "nmap.targetNotAllowed");
    }

    #[test]
    fn rpc_call_valid_token_runs_once() {
        let state = test_state();
        let bound = json!({"target": "localhost", "ports": "1-1024", "serviceScan": true});
        let token = {
            let mut store = state.approvals.lock().unwrap();
            store.issue("run_nmap", "localhost", &bound)
        };
        let req = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "run_nmap", "arguments": {"target": "localhost", "ports": "1-1024", "serviceScan": true, "approvalToken": token}}});
        let r = handle_rpc(&req, &state);
        assert!(r.get("error").is_none(), "hasil: {r}");
        let text = r["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(text).unwrap()["ok"], true);
        // Token sudah dipakai — kedua kali ditolak.
        let r2 = handle_rpc(&req, &state);
        assert_eq!(r2["error"]["code"], -32602);
    }

    #[test]
    fn rpc_call_wrong_bound_args_rejected() {
        let state = test_state();
        // Token diterbitkan untuk ports 80, tapi call memakai 1-1024.
        let bound = json!({"target": "localhost", "ports": "80", "serviceScan": true});
        let token = {
            let mut store = state.approvals.lock().unwrap();
            store.issue("run_nmap", "localhost", &bound)
        };
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "run_nmap", "arguments": {"target": "localhost", "approvalToken": token}}}),
            &state,
        );
        assert_eq!(r["error"]["code"], -32602);
    }

    #[test]
    fn rpc_call_runner_error_is_error_result() {
        let state = Arc::new(ServerState {
            bearer_token: "t".to_string(),
            approvals: Arc::new(Mutex::new(ApprovalStore::new())),
            run_tool: Arc::new(|_, _| Err(ToolError::with_detail("tool.nmapFailed", "boom"))),
        });
        let bound = json!({"target": "localhost", "ports": "1-1024", "serviceScan": true});
        let token = {
            let mut store = state.approvals.lock().unwrap();
            store.issue("run_nmap", "localhost", &bound)
        };
        let r = handle_rpc(
            &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "run_nmap", "arguments": {"target": "localhost", "approvalToken": token}}}),
            &state,
        );
        // Bukan JSON-RPC error — melainkan result dengan isError:true.
        assert!(r.get("error").is_none());
        assert_eq!(r["result"]["isError"], true);
        let text = r["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(parsed["code"], "tool.nmapFailed");
    }

    // ---------- Server HTTP sungguhan (127.0.0.1:0) ----------

    fn start_live_server() -> McpServerHandle {
        start_mcp_server(McpServerOptions {
            bearer_token: "token-live".to_string(),
            approvals: Arc::new(Mutex::new(ApprovalStore::new())),
            run_tool: Some(Arc::new(|_, _| Ok(json!({"ok": true})))),
        })
        .expect("server live bisa start")
    }

    fn live_agent() -> ureq::Agent {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(10)))
            .http_status_as_error(false)
            .build();
        ureq::Agent::new_with_config(config)
    }

    /// POST mentah; Ok(status, body) bila server menjawab, Err bila
    /// koneksi diputus tanpa respons (kasus body > 1 MB).
    fn raw_post(
        url: &str,
        bearer: Option<&str>,
        body: &str,
    ) -> Result<(u16, String), String> {
        let mut req = live_agent()
            .post(url)
            .header("Content-Type", "application/json");
        if let Some(b) = bearer {
            req = req.header("Authorization", &format!("Bearer {b}"));
        }
        match req.send(body.to_string()) {
            Ok(mut resp) => Ok((
                resp.status().as_u16(),
                resp.body_mut().read_to_string().unwrap_or_default(),
            )),
            Err(e) => Err(e.to_string()),
        }
    }

    fn rpc_envelope(method: &str, params: serde_json::Value) -> String {
        serde_json::to_string(&json!({
            "jsonrpc": "2.0", "id": 1, "method": method, "params": params,
        }))
        .unwrap()
    }

    #[test]
    fn live_no_bearer_returns_401() {
        let handle = start_live_server();
        let (status, body) = raw_post(
            handle.url(),
            None,
            &rpc_envelope("tools/list", json!({})),
        )
        .unwrap();
        assert_eq!(status, 401);
        assert!(body.contains("Unauthorized"));
        handle.stop();
    }

    #[test]
    fn live_wrong_path_and_method_return_404() {
        let handle = start_live_server();
        let base = format!("http://127.0.0.1:{}/bukan", handle.port());
        let (status, _) = raw_post(
            &base,
            Some("token-live"),
            &rpc_envelope("tools/list", json!({})),
        )
        .unwrap();
        assert_eq!(status, 404);
        // GET /mcp (bukan POST) juga 404.
        let resp = live_agent().get(handle.url()).call();
        match resp {
            Ok(r) => assert_eq!(r.status().as_u16(), 404),
            Err(e) => panic!("GET /mcp harus dijawab 404, bukan error transport: {e}"),
        }
        handle.stop();
    }

    #[test]
    fn live_non_json_body_returns_32700() {
        let handle = start_live_server();
        let (status, body) =
            raw_post(handle.url(), Some("token-live"), "bukan-json{").unwrap();
        assert_eq!(status, 200);
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["error"]["code"], -32700);
        handle.stop();
    }

    #[test]
    fn live_body_over_1mb_returns_413_and_never_runs_tool() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        let calls2 = Arc::clone(&calls);
        let handle = start_mcp_server(McpServerOptions {
            bearer_token: "token-live".to_string(),
            approvals: Arc::new(Mutex::new(ApprovalStore::new())),
            run_tool: Some(Arc::new(move |_, _| {
                calls2.fetch_add(1, Ordering::SeqCst);
                Ok(json!({"ok": true}))
            })),
        })
        .unwrap();
        let big = "x".repeat(MAX_BODY_BYTES + 1);
        let (status, body) =
            raw_post(handle.url(), Some("token-live"), &big).unwrap();
        assert_eq!(status, 413);
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["error"]["code"], -32700);
        // Tool TIDAK PERNAH jalan untuk body yang ditolak.
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        handle.stop();
    }

    #[test]
    fn live_initialize_and_tools_list_over_http() {
        let handle = start_live_server();
        let (status, body) = raw_post(
            handle.url(),
            Some("token-live"),
            &rpc_envelope("initialize", json!({})),
        )
        .unwrap();
        assert_eq!(status, 200);
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(parsed["result"]["serverInfo"]["name"], "bountyswarm-mcp");
        let (_, body) = raw_post(
            handle.url(),
            Some("token-live"),
            &rpc_envelope("tools/list", json!({})),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["result"]["tools"].as_array().unwrap().len(), 3);
        handle.stop();
    }

    #[test]
    fn live_unknown_method_returns_32601_and_unknown_tool_32602() {
        let handle = start_live_server();
        let (_, body) = raw_post(
            handle.url(),
            Some("token-live"),
            &rpc_envelope("tools/bogus", json!({})),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["error"]["code"], -32601);
        let (_, body) = raw_post(
            handle.url(),
            Some("token-live"),
            &rpc_envelope(
                "tools/call",
                json!({"name": "run_zap", "arguments": {"approvalToken": "x"}}),
            ),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["error"]["code"], -32602);
        handle.stop();
    }

    #[test]
    fn live_call_without_token_returns_32602() {
        let handle = start_live_server();
        let (_, body) = raw_post(
            handle.url(),
            Some("token-live"),
            &rpc_envelope(
                "tools/call",
                json!({"name": "run_nmap", "arguments": {"target": "localhost"}}),
            ),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["error"]["code"], -32602);
        handle.stop();
    }

    #[test]
    fn live_token_valid_once_then_reused_rejected() {
        use crate::mcp::client::call_mcp_tool;
        let approvals = Arc::new(Mutex::new(ApprovalStore::new()));
        let bound = json!({"target": "localhost", "ports": "1-1024", "serviceScan": true});
        let token = {
            let mut store = approvals.lock().unwrap();
            store.issue("run_nmap", "localhost", &bound)
        };
        let handle = start_mcp_server(McpServerOptions {
            bearer_token: "token-live".to_string(),
            approvals,
            run_tool: Some(Arc::new(|_, _| Ok(json!({"ok": true})))),
        })
        .unwrap();
        let args = json!({"target": "localhost", "approvalToken": token});
        let ok = call_mcp_tool(handle.url(), "token-live", "run_nmap", &args).unwrap();
        assert_eq!(ok["ok"], true);
        let err = call_mcp_tool(handle.url(), "token-live", "run_nmap", &args).unwrap_err();
        assert_eq!(err.code, "mcp.error");
        handle.stop();
    }
}
