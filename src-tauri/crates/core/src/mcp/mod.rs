//! MCP lokal — port `electron/mcp/` (server, client, approvals).
//!
//! Server JSON-RPC 2.0 di atas HTTP (127.0.0.1 saja, Bearer per-launch,
//! approvalToken sekali pakai), client-nya, dan ApprovalStore.
//! Token TIDAK PERNAH ditulis ke log/audit di modul mana pun di sini.

pub mod approvals;
pub mod client;
pub mod server;
