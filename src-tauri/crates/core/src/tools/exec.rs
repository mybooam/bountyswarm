//! Eksekusi tool eksternal — port `electron/mcp/exec.ts`.
//!
//! Menggunakan `std::process::Command` (bukan shell) karena dua alasan:
//! - stdin ditutup eksplisit (`Stdio::null()` = /dev/null). Nuclei
//!   v3.11.1 menunggu stdin terbuka selamanya setelah scan selesai
//!   (ia membaca target dari stdin bila tersedia); dengan stdin terbuka,
//!   setiap run nuclei mencapai timeout walau scan-nya sendiri selesai
//!   dalam milidetik.
//! - timeout + batas output diimplementasikan sendiri (polling +
//!   kill), dengan perilaku yang sama seperti TS: exit non-nol yang
//!   tetap menulis stdout diteruskan apa adanya.
//!
//! stdout/stderr dibaca di thread terpisah supaya tidak deadlock saat
//! salah satu pipe penuh sementara tool masih menulis ke pipe lainnya.

use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::MAX_BUFFER_BYTES;

/// Opsi eksekusi — sama dengan `{timeout, maxBuffer}` di TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExecOpts {
    pub timeout: Duration,
    pub max_buffer: usize,
}

impl ExecOpts {
    pub fn new(timeout: Duration) -> Self {
        ExecOpts { timeout, max_buffer: MAX_BUFFER_BYTES }
    }
}

/// Hasil eksekusi — `{stdout, stderr}` (string UTF-8, lossy seperti
/// `Buffer.toString('utf-8')` di Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecOutput {
    pub stdout: String,
    pub stderr: String,
}

/// Error eksekusi — dipetakan runner ke kode `tool.*` (lihat `runners`).
/// `OutputTooLarge` TIDAK punya kode katalog TS: di TS itu Error biasa
/// dengan pesan 'Output tool melebihi batas maksimum.' (lihat `ToolError`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExecError {
    /// Biner tidak ditemukan (ENOENT) — runner memetakannya ke
    /// `tool.*NotInstalled` (berisi instruksi pemasangan).
    NotFound,
    /// Timeout tercapai — proses di-kill.
    TimedOut,
    /// Exit non-nol tanpa stdout — `detail` = stderr (dipotong 300
    /// karakter) atau `exit code N`.
    Failed { detail: String },
    /// Output gabungan melebihi [`MAX_BUFFER_BYTES`] — proses di-kill.
    OutputTooLarge,
}

impl std::fmt::Display for ExecError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ExecError::NotFound => f.write_str("tool binary not found"),
            ExecError::TimedOut => f.write_str("tool timed out"),
            ExecError::Failed { detail } => write!(f, "tool failed: {detail}"),
            ExecError::OutputTooLarge => f.write_str("Output tool melebihi batas maksimum."),
        }
    }
}

impl std::error::Error for ExecError {}

/// Fungsi eksekusi yang bisa di-inject (untuk test: stub menggantikan
/// biner sungguhan). Blanket impl untuk closure supaya test bisa
/// memakai closure langsung.
pub trait ExecFn {
    fn exec(&self, file: &str, args: &[String], opts: ExecOpts) -> Result<ExecOutput, ExecError>;
}

impl<F> ExecFn for F
where
    F: Fn(&str, &[String], ExecOpts) -> Result<ExecOutput, ExecError>,
{
    fn exec(&self, file: &str, args: &[String], opts: ExecOpts) -> Result<ExecOutput, ExecError> {
        self(file, args, opts)
    }
}

/// Implementasi sungguhan — `SystemExec` memakai [`run_command`].
#[derive(Debug, Default)]
pub struct SystemExec;

impl ExecFn for SystemExec {
    fn exec(&self, file: &str, args: &[String], opts: ExecOpts) -> Result<ExecOutput, ExecError> {
        run_command(file, args, opts)
    }
}

fn spawn_reader(
    mut pipe: impl Read + Send + 'static,
    total: Arc<AtomicUsize>,
    exceeded: Arc<AtomicBool>,
    max_buffer: usize,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            if exceeded.load(Ordering::Relaxed) {
                break;
            }
            match pipe.read(&mut buf) {
                Ok(0) => break, // EOF
                Ok(n) => {
                    out.extend_from_slice(&buf[..n]);
                    let size = total.fetch_add(n, Ordering::Relaxed) + n;
                    if size > max_buffer {
                        exceeded.store(true, Ordering::Relaxed);
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        out
    })
}

#[cfg(windows)]
fn hide_console_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW (0x08000000) — sama dengan `windowsHide: true` di TS.
    cmd.creation_flags(0x08000000);
}

#[cfg(not(windows))]
fn hide_console_window(_cmd: &mut Command) {}

/// Jalankan proses TANPA shell, stdin `null`, timeout + maxBuffer.
/// Perilaku exit sama dengan TS: exit 0 ATAU stdout tidak kosong →
/// `Ok`; exit non-nol tanpa stdout → `Failed`.
pub fn run_command(file: &str, args: &[String], opts: ExecOpts) -> Result<ExecOutput, ExecError> {
    let mut cmd = Command::new(file);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_console_window(&mut cmd);
    let mut child: Child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(ExecError::NotFound),
        Err(e) => return Err(ExecError::Failed { detail: e.to_string() }),
    };
    let stdout_pipe = child.stdout.take().expect("exec: stdout pipe tidak ada");
    let stderr_pipe = child.stderr.take().expect("exec: stderr pipe tidak ada");
    let total = Arc::new(AtomicUsize::new(0));
    let exceeded = Arc::new(AtomicBool::new(false));
    let out_handle = spawn_reader(stdout_pipe, total.clone(), exceeded.clone(), opts.max_buffer);
    let err_handle = spawn_reader(stderr_pipe, total.clone(), exceeded.clone(), opts.max_buffer);
    let deadline = Instant::now() + opts.timeout;
    loop {
        if exceeded.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = out_handle.join();
            let _ = err_handle.join();
            return Err(ExecError::OutputTooLarge);
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let stdout_bytes = out_handle.join().unwrap_or_default();
                let stderr_bytes = err_handle.join().unwrap_or_default();
                let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
                let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();
                if status.success() || !stdout.trim().is_empty() {
                    return Ok(ExecOutput { stdout, stderr });
                }
                let detail = if stderr.trim().is_empty() {
                    format!(
                        "exit code {}",
                        status.code().map(|c| c.to_string()).unwrap_or_else(|| "null".to_string())
                    )
                } else {
                    stderr.trim().chars().take(300).collect()
                };
                return Err(ExecError::Failed { detail });
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(ExecError::TimedOut);
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(ExecError::Failed { detail: e.to_string() });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;

    fn opts_timeout(secs: u64) -> ExecOpts {
        ExecOpts { timeout: Duration::from_secs(secs), max_buffer: MAX_BUFFER_BYTES }
    }

    /// Buat skrip executable sementara di direktori temp unik.
    /// Mengembalikan path skrip + direktori (dihapus pemanggil).
    fn make_script(body: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-exec-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("stub.sh");
        {
            let mut f = std::fs::File::create(&path).unwrap();
            f.write_all(body.as_bytes()).unwrap();
        }
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&path, perms).unwrap();
        (path, dir)
    }

    #[test]
    fn echo_succeeds_and_captures_stdout_and_stderr() {
        let out = run_command("/bin/echo", &["hello".to_string()], opts_timeout(10)).unwrap();
        assert_eq!(out.stdout.trim(), "hello");
        let (script, dir) = make_script("#!/bin/sh\necho out-line\necho err-line >&2\nexit 0\n");
        let out = run_command(script.to_str().unwrap(), &[], opts_timeout(10)).unwrap();
        assert_eq!(out.stdout.trim(), "out-line");
        assert_eq!(out.stderr.trim(), "err-line");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn nonzero_exit_without_stdout_is_failed_with_stderr_detail() {
        let e = run_command("/bin/false", &[], opts_timeout(10)).unwrap_err();
        assert_eq!(e, ExecError::Failed { detail: "exit code 1".to_string() });
        let (script, dir) = make_script("#!/bin/sh\necho something >&2\nexit 2\n");
        let e = run_command(script.to_str().unwrap(), &[], opts_timeout(10)).unwrap_err();
        assert_eq!(e, ExecError::Failed { detail: "something".to_string() });
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn nonzero_exit_with_stdout_is_returned_as_ok() {
        // Sama dengan TS: exit non-nol yang tetap menulis stdout diteruskan.
        let (script, dir) = make_script("#!/bin/sh\necho hasil-scan\nexit 3\n");
        let out = run_command(script.to_str().unwrap(), &[], opts_timeout(10)).unwrap();
        assert_eq!(out.stdout.trim(), "hasil-scan");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn timeout_kills_slow_process() {
        let started = Instant::now();
        let e = run_command("/bin/sleep", &["30".to_string()], ExecOpts::new(Duration::from_secs(1))).unwrap_err();
        assert_eq!(e, ExecError::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(10), "harus kembali jauh sebelum sleep 30 dtk");
    }

    #[test]
    fn missing_binary_is_not_found() {
        let e = run_command("/bin/tidak-ada-biner-bountyswarm", &[], opts_timeout(10)).unwrap_err();
        assert_eq!(e, ExecError::NotFound);
    }

    #[test]
    fn stdin_is_closed_so_cat_exits_immediately() {
        // `cat` tanpa argumen membaca stdin: bila stdin dibiarkan terbuka
        // ia menggantung selamanya; dengan stdin null (EOF) ia langsung
        // selesai. Ini bukti langsung pelajaran nuclei v3.11.1.
        let started = Instant::now();
        let out = run_command("/bin/cat", &[], opts_timeout(10)).unwrap();
        assert!(out.stdout.is_empty());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn output_beyond_max_buffer_is_killed() {
        // File 9 MB (> 8 MB) di-cat — harus dibunuh dengan OutputTooLarge.
        let dir = std::env::temp_dir().join(format!(
            "bountyswarm-exec-big-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let big = dir.join("big.txt");
        std::fs::write(&big, vec![b'x'; 9 * 1024 * 1024]).unwrap();
        let started = Instant::now();
        let e = run_command("/bin/cat", &[big.to_string_lossy().into_owned()], opts_timeout(30)).unwrap_err();
        assert_eq!(e, ExecError::OutputTooLarge);
        assert!(started.elapsed() < Duration::from_secs(20));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn failed_detail_is_truncated_to_300_chars() {
        let long = "e".repeat(500);
        let (script, dir) = make_script(&format!("#!/bin/sh\necho {long} >&2\nexit 1\n"));
        let e = run_command(script.to_str().unwrap(), &[], opts_timeout(10)).unwrap_err();
        match e {
            ExecError::Failed { detail } => assert_eq!(detail.chars().count(), 300),
            other => panic!("diharapkan Failed, dapat {other:?}"),
        }
        std::fs::remove_dir_all(dir).ok();
    }
}
