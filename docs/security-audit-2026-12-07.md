# Audit Keamanan Kode BountySwarm — A1 (2026-12-07)

> **Ruang lingkup:** audit KODE BountySwarm sendiri (Electron Phases 1–30 +
> migrasi Tauri T1–T8, branch `tauri-migration`, HEAD `9e99f0d`) — BUKAN
> pentest live, BUKAN audit target. Audit target Cloudflare dengan
> BountySwarm adalah fase terpisah sesudah A1.
>
> **Hasil ringkas:** 19 properti PASS, 4 WAIVED dengan alasan tertulis,
> 0 FAIL. Ditemukan **1 kerentanan dependensi nyata** (lopdf, lihat
> A1-F4) dan **7 temuan terbuka** lain. Tidak ada secret hardcode,
> tidak ada eksekusi shell, tidak ada bypass approval yang ditemukan.
>
> **Script audit (bisa dijalankan ulang):** `npm run security-audit`
> → `scripts/security-audit.mjs`. Exit 0 hanya bila semua cek PASS
> atau WAIVED beralasan.

## 1. Metode

Audit dilakukan dengan membaca kode sumber langsung (bukan dari ingatan
atau ringkasan) dan memeriksa tiap properti dengan pola yang bisa
dijalankan ulang oleh `scripts/security-audit.mjs` (grep/baca file +
cek pola). Nomor baris di tabel ini adalah bukti pada HEAD `9e99f0d`;
pola yang diperiksa script tidak memakai nomor baris supaya tidak rapuh.

Tiga tingkat kejujuran dipakai di seluruh laporan ini:

- **Terverifikasi di kode** — properti ada di sumber dan dicek script.
- **Teruji live** — sudah dibuktikan dengan eksekusi nyata (bukan hanya
  dibaca). Hanya yang benar-benar dijalankan yang diklaim di sini.
- **Belum terbukti** — tidak bisa dibuktikan dari kode/sandbox; dicatat
  sebagai temuan terbuka, bukan diloloskan.

## 2. Tabel temuan — properti keamanan

### 2.1 Electron

| # | Properti | Bukti (file:baris) | Putusan |
|---|----------|-------------------|---------|
| E1 | Window hardened: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` (+ `webSecurity: true`, `allowRunningInsecureContent: false`) | `electron/main.ts:163-169` | **PASS** |
| E2 | Preload hanya mengekspos SATU permukaan `window.bountyAPI` via `contextBridge`; tanpa Node API, tanpa `require`, hanya `ipcRenderer.invoke` | `electron/preload.ts:10`, `:336-343` (api), `:404` (`exposeInMainWorld`) | **PASS** |
| E3 | Semua 44 kanal IPC terdaftar lewat wrapper tunggal `ipc()` yang membungkus `try/catch` + `translateIpcError`; hanya 1 `ipcMain.handle` langsung | `electron/main.ts:397-405`, `:398` | **PASS** |
| E4 | KeyVault: `safeStorage` (enkripsi OS) di main process saja; gagal tertutup bila enkripsi tidak tersedia (throw, tanpa fallback plaintext); file `keys.enc.json` mode `0600`; tidak ada `localStorage` di `src/` | `src/security/keyVault.ts:15`, `:59-66` (throw), `:72` (encrypt), `:85` (decrypt), `:52-54` (0600) | **PASS** |
| E5 | Audit log meredaksi secret: kunci `apiKey/key/token/secret/password/authorization` → `[REDACTED]`, diterapkan di setiap entri | `src/security/auditLog.ts:71`, `:73-78`, `:89` | **PASS** |
| E6 | MCP server Electron: bind HANYA `127.0.0.1` port ephemeral; Bearer dicek dengan `timingSafeEqual`; `tools/call` wajib `approvalToken`; token diterbitkan 32 byte acak, TTL 10 menit, sekali pakai, terikat tool+target+SHA-256 argumen | `electron/mcp/server.ts:122-126`, `:171-183`, `:231`; `electron/mcp/approvals.ts:33`, `:47-60` | **PASS** |
| E7 | Approval-first: Planner memaksa `requiresApproval: true` pada semua langkah tool di kode (bukan dari LLM); Executor menunggu persetujuan Bos via `waitForApproval` | `src/agents/crew.ts:84`, `:123`; `electron/main.ts:114`, `:344`, `:557` | **PASS** |
| E8 | Scope enforcement: `checkScope` dipanggil sebelum tool jalan; pelanggaran diaudit sebagai `tool.blocked_out_of_scope` | `src/scope/scope.ts:92`; `electron/main.ts:295`, `:547`, `:618` | **PASS** |
| E9 | Tanpa shell: `child_process` hanya `spawn(file, args, { stdio: ['ignore','pipe','pipe'] })` di satu file; tidak ada `exec/execSync/spawnSync`, tidak ada `shell: true` | `electron/mcp/exec.ts:15`, `:35` | **PASS** |
| E10 | Tanpa `eval()` / `new Function()` di `src/` + `electron/` | (grep: 0 temuan) | **PASS** |
| E11 | Renderer tidak bisa membuka jendela baru / navigasi keluar: `setWindowOpenHandler` → `deny`; `will-navigate` hanya `http://localhost:5173` (dev) atau `file://` | `electron/main.ts:174-177` | **PASS** |
| E12 | Tanpa secret hardcode di luar kode test: 0 pola kunci kuat (`AKIA…`, `ghp_…`, `sk-…` ≥20 karakter, private key, `AIza…`); satu-satunya `sk-` pendek adalah placeholder tes `sk-ant-key` di `tests/providers.test.ts:57,60` | (grep: 0 temuan di kode produk) | **PASS** |

### 2.2 Tauri

| # | Properti | Bukti (file:baris) | Putusan |
|---|----------|-------------------|---------|
| T1 | Capabilities: tepat 4 permission set `default` plugin (`dialog`, `notification`, `updater`, `opener`), tanpa `*` | `src-tauri/capabilities/default.json` | **PASS** |
| T2 | 42 `#[tauri::command]`; error dikembalikan sebagai `CommandError { code, message, params? }` dengan nama kode yang SAMA dengan katalog Electron | `src-tauri/src/commands/mod.rs:216`, `:225`, `:234`, `:244` | **PASS** |
| T3 | KeyVault Tauri via OS keychain (`keyring::Entry` — Secret Service/DPAPI); metadata `keys.json` hanya berisi nama provider, bukan key | `src-tauri/crates/core/src/keyvault.rs:47`, `:102-121`, `:219` | **PASS** |
| T4 | MCP server Rust: bind `127.0.0.1:0`; Bearer dibandingkan waktu-konstan (`bearer_matches`); TTL approval 10 menit; `verify` menandai token terpakai | `src-tauri/crates/core/src/mcp/server.rs:184`, `:445`; `src-tauri/crates/core/src/mcp/approvals.rs:19`, `:137-160` | **PASS** |
| T5 | Opener hanya membuka URL laporan HackerOne: allowlist `https://hackerone.com/reports/` + sisa digit saja, dicek SEBELUM `open_url`; hanya 1 call site | `src-tauri/src/commands/hackerone_cmds.rs:273-282` | **PASS** |
| T6 | Updater pubkey masih placeholder `TODO-GENERATE-MINISIGN-PUBKEY-DAN-ISI-DI-SINI` | `src-tauri/tauri.conf.json:35-40` | **WAIVED** — fail-closed, lihat A1-F1 |
| T7 | PDF Tauri via `printpdf` (tanpa Chromium `printToPDF`) | `src-tauri/crates/core/src/pdf.rs:24-25`, `:464` | **PASS** |
| T8 | Tanpa shell di Rust: tidak ada `"sh"` / `"cmd"` / `"/C"`; `Command::new` hanya di `tools/exec.rs` dengan array argumen | `src-tauri/crates/core/src/tools/exec.rs:145` | **PASS** |
| T9 | Content-Security-Policy | tidak ada di `src/ui/index.html` maupun `tauri.conf.json` | **WAIVED** — lihat A1-F6 |

### 2.3 Dependensi

| # | Properti | Bukti | Putusan |
|---|----------|-------|---------|
| D1 | `npm audit` (dependensi JS) | **Tidak dapat dijalankan di sandbox:** endpoint audit registry npm diblokir kebijakan egress (`403 policy_denied` pada `POST /-/npm/v1/security/audits/quick`) | **WAIVED** — lihat A1-F5 |
| D2 | `cargo audit` (dependensi Rust, 690 crate, 1617 advisory) | 1 kerentanan + 11 peringatan (detail di §3, A1-F4) | **WAIVED** — lihat A1-F4 |

## 3. Temuan terbuka (A1-F1..A1-F8)

### A1-F1 — Updater Tauri: pubkey masih placeholder (WAIVED, fail-closed)
`tauri.conf.json:39` masih berisi `TODO-GENERATE-MINISIGN-PUBKEY-DAN-ISI-DI-SINI`.
Perilaku saat ini **fail-closed**: cek update live mendarat di status `error`
(tidak ada update tanpa tanda tangan yang bisa terpasang). Ini BUKAN lolos —
sebelum update check bisa jalan, user harus: (1) generate minisign key
(`npx @tauri-apps/cli signer generate`), (2) isi `.key.pub` ke `pubkey`,
(3) sertakan `latest.json` bertanda tangan di tiap GitHub release.
Lihat README § T8.

### A1-F2 — Keychain OS live belum terbukti (belum terbukti)
Sandbox tidak punya Secret Service, jadi round-trip keychain asli (simpan →
restart → baca kembali) belum pernah dijalankan — baik untuk safeStorage
Electron maupun keyring Tauri. Yang terbukti: kode fail-closed bila backend
enkripsi tidak tersedia (`keyVault.ts:59-66`), dan test keyring di sandbox
hanya membuktikan error bertipe, bukan penyimpanan nyata. **Butuh uji di
mesin Bos** (simpan key di Settings Tauri → tutup aplikasi → buka lagi →
key masih terdaftar).

### A1-F3 — Tanpa code signing (belum terbukti / diketahui)
Baik build Electron maupun Tauri tidak ditandatangani (tidak ada sertifikat).
Dampak: SmartScreen (Windows) / Gatekeeper (macOS) memberi peringatan saat
instal pertama. Ini keputusan sadar sejauh ini (belum ada sertifikat), bukan
celah kode — dicatat supaya eksplisit.

### A1-F4 — cargo audit: 1 kerentanan + 11 peringatan (WAIVED, temuan nyata)
Dijalankan 2026-12-07 dengan `cargo-audit` 0.23.0 (advisory DB 1617 entri,
690 crate):

- **Kerentanan (1): `lopdf 0.35.0` — RUSTSEC-2026-0187**, stack overflow via
  objek PDF bersarang dalam. Perbaikan: upgrade ke `lopdf ≥0.42.0` (via
  `printpdf` yang lebih baru). **Eksploitabilitas di BountySwarm rendah:**
  aplikasi tidak pernah mem-parse PDF tak tepercaya — `printpdf` hanya
  dipakai untuk *generate* PDF dari markdown laporan sendiri
  (`crates/core/src/pdf.rs`). Tetap tercatat sebagai utang: naikkan
  `printpdf` begitu versi yang memakai `lopdf ≥0.42.0` tersedia.
- **Peringatan (11):** `chrono 0.4.45` unmaintained (RUSTSEC-2026-0543,
  tanpa perbaikan tersedia); `fxhash 0.2.1`, `kuchiki 0.8.1`,
  `proc-macro-error 1.0.4`, `rustybuzz 0.20.1`, `ttf-parser 0.15.2` +
  `0.25.1`, `zbus_names 4.3.5`, `zvariant 5.15.1`, `zvariant_derive 5.15.1`
  (semua unmaintained, tanpa perbaikan tersedia); `rand 0.7.3` unsound
  (RUSTSEC-2026-0097 — hanya relevan bila memakai custom logger dengan
  `rand::rng()`; core memakai `rand 0.9` untuk token approval).
- **Caveat:** pemeriksaan "yanked" sebagian gagal (timeout registry di
  sandbox), jadi hasil audit Rust parsial pada dimensi itu.

### A1-F5 — npm audit tidak dapat dijalankan di sandbox (belum terbukti)
`npm audit` gagal dengan `403 policy_denied` (endpoint audit registry
diblokir kebijakan egress sandbox). Dependensi JS **belum diaudit sama
sekali** di A1. **Jalankan `npm audit` di mesin Bos atau CI** dan catat
hasilnya; script `security-audit` akan otomatis memakai hasilnya bila
endpoint bisa dijangkau.

### A1-F6 — Tanpa Content-Security-Policy (WAIVED, minor)
Tidak ada meta CSP di `src/ui/index.html` maupun di `tauri.conf.json`.
Risiko saat ini rendah: renderer hanya memuat bundel lokal (`file://` di
produksi, Vite dev server di dev) dan `window.open`/navigasi sudah diblokir
(E11). CSP tetap direkomendasikan sebagai defense-in-depth (mis.
`default-src 'self'`), terutama bila renderer suatu saat memuat konten
jarak jauh.

### A1-F7 — Submit HackerOne live belum diuji (belum terbukti)
Alur submit + impor HackerOne baru terverifikasi stub/probe (tanpa auth,
endpoint mengembalikan 401 — endpoint hidup). Submit sungguhan butuh
kredensial API HackerOne asli + `team_handle` program. Bukan temuan kode —
dicatat supaya tidak diklaim sebagai teruji.

### A1-F8 — App crate Tauri belum pernah di-`cargo check` di sandbox (belum terbukti)
Batasan sandbox yang sudah dikenal (T1): dependensi sistem Linux Tauri
(gtk/webkit) tidak terpasang dan tidak bisa dipasang. Semua klaim Tauri di
atas adalah verifikasi **kode** + test crate `bountyswarm-core` (337 test);
pembuktian kompilasi app crate datang dari T9 (Windows, berhasil
2026-12-07).

## 4. Yang TERUJI LIVE (bukan hanya dibaca)

- MCP server Electron: test HTTP sungguhan di `127.0.0.1:0` (bagian dari
  Vitest fase 6) — termasuk penolakan tanpa Bearer dan tanpa approvalToken.
- Approval sekali pakai + TTL + hash binding: unit test `tests/` (Vitest)
  dan `crates/core` (cargo test) — keduanya hijau pada gate A1
  (Vitest 382/382, core 337/337).
- Redaksi audit log + KeyVault fail-closed: unit test (Vitest).
- `cargo audit` benar-benar dijalankan (D2) — bukan klaim.
- Yang TIDAK teruji live: keychain OS (A1-F2), submit H1 (A1-F7),
  `npm audit` (A1-F5), code signing (A1-F3).

## 5. Cara menjalankan ulang audit

```sh
npm run security-audit   # node scripts/security-audit.mjs
```

Script mencetak `PASS` / `FAIL` / `WAIVED` (beralasan) per cek + ringkasan,
dan exit 0 hanya bila tidak ada `FAIL`. Cek dependensi (D1/D2) menjalankan
`npm audit` dan `cargo audit` asli bila tool-nya tersedia; bila tidak bisa
dijalankan, statusnya `WAIVED` dengan alasan yang tercetak — tidak pernah
skip diam-diam. Bila properti keamanan diubah di kode (mis. menambah
permission Tauri atau mengubah bind MCP), script akan FAIL sampai
propertinya diperbaiki atau temuannya dicatat sebagai WAIVED beralasan +
temuan terbuka baru di laporan ini.

## 6. Gate A1 (dijalankan koordinator, 2026-12-07)

- `npm run security-audit`: **19 PASS, 4 WAIVED, 0 FAIL** (exit 0).
- Vitest: **382/382**.
- `cargo test -p bountyswarm-core`: **337/337**.
- Typecheck + Electron build: lolos (kode produk tidak berubah).
- `git status`: hanya file baru fase ini (script + laporan + README +
  package.json).
