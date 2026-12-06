//! MCP Client — port `electron/mcp/client.ts`.
//!
//! Main process berbicara ke MCP server lokal lewat HTTP + JSON-RPC
//! (bukan pemanggilan fungsi langsung). Transport memakai `ureq`
//! (sudah dipakai provider LLM di T4).

use std::time::Duration;

use crate::tools::ToolError;

/// Timeout total satu pemanggilan MCP — lebih panjang dari timeout tool
/// terlama (sqlmap 300 dtk) supaya hasil tool tidak terpotong di client.
pub const MCP_CLIENT_TIMEOUT: Duration = Duration::from_secs(660);

fn agent() -> ureq::Agent {
    // ureq 3: `config_builder().build()` menghasilkan `Config`,
    // lalu `Agent::new_with_config` (pola yang sama dipakai llm/http.rs).
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(MCP_CLIENT_TIMEOUT))
        .http_status_as_error(false)
        .build();
    ureq::Agent::new_with_config(config)
}

fn new_request_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn post_rpc(
    base_url: &str,
    bearer_token: &str,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, ToolError> {
    let body = serde_json::json!({
        "jsonrpc": "2.0",
        "id": new_request_id(),
        "method": method,
        "params": params,
    });
    // ureq core tanpa fitur `json` (sama seperti llm/http.rs T4):
    // body dikirim sebagai string, Content-Type sudah di-set manual.
    let body_str = serde_json::to_string(&body).unwrap_or_else(|_| "{}".to_string());
    let mut response = match agent()
        .post(base_url)
        .header("Content-Type", "application/json")
        .header("Authorization", &format!("Bearer {bearer_token}"))
        .send(body_str)
    {
        Ok(r) => r,
        Err(e) => {
            return Err(ToolError::with(
                "mcp.unreachable",
                "detail",
                e.to_string(),
            ))
        }
    };
    if response.status() == 401 {
        return Err(ToolError::new("mcp.unauthorized"));
    }
    let text = response.body_mut().read_to_string().unwrap_or_default();
    serde_json::from_str(&text).map_err(|_| {
        ToolError::with("mcp.error", "detail", "respons MCP bukan JSON")
    })
}

/// Panggil satu tool lewat MCP — port `callMcpTool` di TS.
///
/// Hasil tool dikembalikan sebagai JSON yang sudah di-parse (isi
/// `content[0].text`). Bila server mengembalikan error dengan
/// `data.errorCode`, error itu dilempar dengan kode tersebut (sama
/// seperti TS yang melempar `CodedError` dari `errorCode`).
pub fn call_mcp_tool(
    base_url: &str,
    bearer_token: &str,
    name: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, ToolError> {
    let data = post_rpc(
        base_url,
        bearer_token,
        "tools/call",
        serde_json::json!({ "name": name, "arguments": args }),
    )?;
    if let Some(error) = data.get("error") {
        if let Some(code) = error
            .get("data")
            .and_then(|d| d.get("errorCode"))
            .and_then(|c| c.as_str())
        {
            let mut err = ToolError::new(code);
            if let Some(params) = error.get("data").and_then(|d| d.get("params")) {
                if let Some(obj) = params.as_object() {
                    for (k, v) in obj {
                        if let Some(s) = v.as_str() {
                            err = err.with_param(k, s);
                        } else {
                            err = err.with_param(k, v.to_string());
                        }
                    }
                }
            }
            return Err(err);
        }
        return Err(ToolError::with(
            "mcp.error",
            "detail",
            error
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("unknown"),
        ));
    }
    let text = data
        .get("result")
        .and_then(|r| r.get("content"))
        .and_then(|c| c.as_array())
        .and_then(|a| a.first())
        .and_then(|c| c.get("text"))
        .and_then(|t| t.as_str());
    let Some(text) = text else {
        return Err(ToolError::new("mcp.noContent"));
    };
    serde_json::from_str(text).map_err(|_| ToolError::new("mcp.nonJson"))
}

/// Daftar nama tool dari server — port `listMcpTools` di TS.
pub fn list_mcp_tools(base_url: &str, bearer_token: &str) -> Result<Vec<String>, ToolError> {
    let data = post_rpc(base_url, bearer_token, "tools/list", serde_json::json!({}))?;
    // post_rpc tidak memeriksa status non-401; tools/list yang gagal
    // (mis. 404/500) mengembalikan error JSON-RPC atau bukan JSON.
    // TS: `!res.ok` → mcp.listFailed. Di sini: bila tidak ada `result`,
    // anggap list gagal.
    let Some(tools) = data
        .get("result")
        .and_then(|r| r.get("tools"))
        .and_then(|t| t.as_array())
    else {
        return Err(ToolError::new("mcp.listFailed"));
    };
    Ok(tools
        .iter()
        .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .filter(|s| !s.is_empty())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::approvals::ApprovalStore;
    use crate::mcp::server::{start_mcp_server, McpServerOptions};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    fn start_test_server() -> crate::mcp::server::McpServerHandle {
        let approvals = Arc::new(Mutex::new(ApprovalStore::new()));
        start_mcp_server(McpServerOptions {
            bearer_token: "token-test".to_string(),
            approvals,
            run_tool: Some(Arc::new(|_, _| {
                Ok(json!({"tool": "run_nmap", "target": "localhost", "openPorts": []}))
            })),
        })
        .expect("server test bisa start")
    }

    #[test]
    fn client_list_and_call_against_real_server() {
        let handle = start_test_server();
        let names = list_mcp_tools(handle.url(), "token-test").unwrap();
        assert_eq!(names, vec!["run_nmap", "run_nuclei", "run_sqlmap"]);
        let result = call_mcp_tool(
            handle.url(),
            "token-test",
            "run_nmap",
            &json!({"target": "localhost", "approvalToken": "dummy-tidak-dipakai-karena-stub"}),
        );
        // Stub runner diabaikan? TIDAK — server memverifikasi token dulu.
        // Token dummy harus ditolak -32602 → client melempar mcp.error.
        let err = result.unwrap_err();
        assert_eq!(err.code, "mcp.error");
        handle.stop();
    }

    #[test]
    fn client_call_with_valid_token_returns_parsed_json() {
        let approvals = Arc::new(Mutex::new(ApprovalStore::new()));
        let bound = json!({"target": "localhost", "ports": "1-1024", "serviceScan": true});
        let token = {
            let mut store = approvals.lock().unwrap();
            store.issue("run_nmap", "localhost", &bound)
        };
        let handle = start_mcp_server(McpServerOptions {
            bearer_token: "token-test".to_string(),
            approvals,
            run_tool: Some(Arc::new(|_, _| {
                Ok(json!({"tool": "run_nmap", "target": "localhost", "openPorts": [{"port": 22}]}))
            })),
        })
        .unwrap();
        let result = call_mcp_tool(
            handle.url(),
            "token-test",
            "run_nmap",
            &json!({"target": "localhost", "approvalToken": token}),
        )
        .unwrap();
        assert_eq!(result["target"], "localhost");
        assert_eq!(result["openPorts"][0]["port"], 22);
        handle.stop();
    }

    #[test]
    fn client_unreachable_and_unauthorized() {
        // Port yang pasti tertutup (server tidak jalan di sana).
        let err = call_mcp_tool(
            "http://127.0.0.1:1/mcp",
            "token",
            "run_nmap",
            &json!({"target": "localhost"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "mcp.unreachable");

        let handle = start_test_server();
        let err = call_mcp_tool(
            handle.url(),
            "token-salah",
            "run_nmap",
            &json!({"target": "localhost"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "mcp.unauthorized");
        handle.stop();
    }

    #[test]
    fn client_error_code_passthrough() {
        let handle = start_test_server();
        // Argumen tidak valid → server -32602 + errorCode nmap.*.
        let err = call_mcp_tool(
            handle.url(),
            "token-test",
            "run_nmap",
            &json!({"target": "exa mple.com", "approvalToken": "x"}),
        )
        .unwrap_err();
        assert_eq!(err.code, "nmap.targetNotAllowed");
        handle.stop();
    }
}
