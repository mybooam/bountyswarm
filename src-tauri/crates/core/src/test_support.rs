//! Stub HTTP lokal untuk test provider — tanpa jaringan eksternal.
//!
//! Mengikat `TcpListener` di 127.0.0.1:0, melayani SATU request, menangkap
//! request-nya (method, path, header, body) untuk assertion, lalu berhenti.
//! Dipakai test provider (gemini/deepseek/claude/ollama) sebagai pengganti
//! API sungguhan.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

/// Request yang ditangkap stub — untuk assertion di test.
#[derive(Debug)]
pub struct CapturedRequest {
    pub method: String,
    pub path: String,
    /// Header dengan key lowercase.
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _ => "Status",
    }
}

fn serve(listener: TcpListener, status: u16, body: &str, delay: Duration, tx: std::sync::mpsc::Sender<CapturedRequest>) {
    // Accept dengan batas waktu supaya test yang gagal request tidak
    // menggantung selamanya.
    listener.set_nonblocking(true).ok();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                handle_one(stream, status, body, delay, tx);
                return;
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if std::time::Instant::now() > deadline {
                    return;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => return,
        }
    }
}

fn handle_one(
    mut stream: std::net::TcpStream,
    status: u16,
    body: &str,
    delay: Duration,
    tx: std::sync::mpsc::Sender<CapturedRequest>,
) {
    let mut reader = BufReader::new(stream.try_clone().expect("stub: try_clone gagal"));
    // Baris request: "POST /path HTTP/1.1".
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() {
        return;
    }
    let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
    let method = parts.first().copied().unwrap_or("").to_string();
    let path = parts.get(1).copied().unwrap_or("").to_string();
    let mut headers: HashMap<String, String> = HashMap::new();
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    break;
                }
                if let Some((k, v)) = trimmed.split_once(':') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim().to_string();
                    if key == "content-length" {
                        content_length = val.parse().unwrap_or(0);
                    }
                    headers.insert(key, val);
                }
            }
        }
    }
    let mut body_bytes = vec![0u8; content_length];
    if content_length > 0 {
        let _ = reader.read_exact(&mut body_bytes);
    }
    let captured = CapturedRequest {
        method,
        path,
        headers,
        body: body_bytes,
    };
    let _ = tx.send(captured);
    if !delay.is_zero() {
        std::thread::sleep(delay);
    }
    let response = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        reason_phrase(status),
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// Jalankan stub yang melayani satu request lalu berhenti.
/// Mengembalikan (base_url, receiver request, handle thread).
pub fn serve_once(
    status: u16,
    body: &str,
) -> (
    String,
    Receiver<CapturedRequest>,
    std::thread::JoinHandle<()>,
) {
    serve_once_delayed(status, body, Duration::ZERO)
}

/// Sama dengan [`serve_once`], tapi menunggu `delay` sebelum membalas
/// (dipakai test timeout).
pub fn serve_once_delayed(
    status: u16,
    body: &str,
    delay: Duration,
) -> (
    String,
    Receiver<CapturedRequest>,
    std::thread::JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("stub: tidak bisa bind 127.0.0.1:0");
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = channel();
    let body_owned = body.to_string();
    let handle = std::thread::spawn(move || serve(listener, status, &body_owned, delay, tx));
    (format!("http://127.0.0.1:{port}"), rx, handle)
}
