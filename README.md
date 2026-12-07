# BountySwarm — Local Bug Bounty Command Center

Desktop lokal (Electron + TypeScript) untuk Bos yang memberi perintah tingkat
tinggi ke tim 4 agen AI (Planner, Executor, Analyst, Reporter).

> **Fase 30 — Deteksi prefers-contrast OS (selesai).** Mode
> kontras tinggi kini tri-state: Otomatis mengikuti pengaturan
> kontras OS, atau dipaksa Nyala/Mati; status efektif tampil di
> Pengaturan.

## Struktur

```
bountyswarm/
├── electron/
│   ├── main.ts          # BrowserWindow hardened, IPC, audit log
│   ├── preload.ts       # contextBridge — SATU-SATUNYA jembatan ke renderer
│   └── mcp/server.ts    # MCP JSON-RPC (127.0.0.1 + Bearer + approvalToken)
├── src/
│   ├── agents/team.ts   # Definisi 4 agen + Planner lokal Fase 1
│   ├── agents/crew.ts   # Crew native TS: Planner (Fase 2) + Executor (Fase 3)
│   ├── llm/router.ts    # Router Free-Tier-First + fallback (diuji unit)
│   ├── llm/providers/   # gemini / deepseek / ollama / claude (stub Fase 2+)
│   ├── security/
│   │   ├── keyVault.ts  # safeStorage, MAIN PROCESS ONLY
│   │   ├── auditLog.ts  # <userData>/logs/audit.log (JSON lines)
│   │   └── validate.ts  # Validasi input IPC
│   ├── tools/           # nmap: validasi + parsing (pure); nuclei / sqlmap stub Fase 5
│   └── ui/              # React + Vite: Dasbor Perintah, Status Tim, Inbox, Pengaturan
├── electron/mcp/        # approvals.ts, nmap.ts (runner), client.ts
├── tests/               # Vitest: router, planner, ollama, crew, nmap, approvals, mcp-server, executor
├── package.json
└── tsconfig.json / tsconfig.electron.json
```

## Fase 2 — Planner + Ollama lokal

**Keputusan CrewAI:** CrewAI adalah library Python — membawanya ke Electron
berarti membundel runtime Python ke aplikasi desktop, untuk satu agen yang
alurnya masih sekuensial. Sebagai gantinya ada `src/agents/crew.ts`: crew
native TypeScript dengan semantik yang sama (role/goal/backstory per agen,
proses sequential, task = prompt → LLM → parse + validasi → serahkan ke agen
berikutnya). LangGraph.js baru dipertimbangkan di Fase 4 kalau handoff
antar-agen menjadi kompleks.

**Pasang Ollama di mesin Bos (bukan di sandbox — Ollama belum terpasang di sini):**

```bash
curl -fsSL https://ollama.com/install.sh | sh
ollama serve
ollama pull llama3.1:8b   # model default; ganti via env OLLAMA_MODEL
```

Lalu jalankan `npm run dev` — Dasbor Perintah menampilkan status Ollama
(terhubung / tidak berjalan + model terpasang). Kirim perintah, misal
"Pindai example.com untuk XSS dan SQLi" — rencana yang kembali diberi label
**dibuat Ollama** atau **template lokal** (kalau Ollama tidak bisa dipakai,
beserta alasannya). Semua langkah tool tetap `requiresApproval: true` —
dipaksa di kode `parsePlanJson`, bukan mengandalkan LLM.

**Verifikasi tanpa model sungguhan** (yang dipakai di sandbox ini):

```bash
npm run build
npm run verify:phase2   # stub Ollama di 127.0.0.1:11434 + alur provider -> router -> crew
```

Env yang dikenal: `OLLAMA_MODEL` (default `llama3.1:8b`),
`OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`).

## Fase 3 — MCP server + `run_nmap` + persetujuan Bos

**Alur:** Bos menekan **Jalankan** pada langkah `nmap` → Executor meminta
persetujuan → dialog muncul di UI (tool, target, port, -sV) → Bos menekan
**Setujui** → main menerbitkan approvalToken sekali pakai (terikat pada
tool+target+args, 10 menit) → Executor memanggil `tools/call` lewat MCP
(Bearer token per-launch + approvalToken) → server memverifikasi keduanya
**sebelum** menjalankan apa pun → `nmap` berjalan via `execFile` (tanpa
shell, flag dari allowlist) → hasil (port terbuka) kembali ke UI. Ditolak /
timeout 5 menit / token bekas → tool TIDAK berjalan.

**Tentang `electron-mcp-bridge`:** paket itu tidak ditemukan sebagai library
yang terverifikasi, jadi server MCP ditulis langsung di atas `node:http`
(JSON-RPC 2.0: `initialize`, `tools/list`, `tools/call`) — ~150 baris dan
diuji unit. Executor berbicara lewat protokol MCP, bukan pemanggilan fungsi
langsung.

**Nmap:** butuh biner `nmap` di mesin (`sudo apt install nmap` /
`brew install nmap`). Dipakai `-sT` (connect scan, tanpa raw socket) +
`-Pn` + `-T4`, port default `1-1024` (maks 2048 per pemindaian), `-sV`
opsional. Target harus lolos `isAllowedTarget`.

**Verifikasi (nmap + MCP sungguhan, port terbuka sungguhan):**

```bash
npm run build
npm run verify:phase3   # listener TCP di 127.0.0.1:18099 + tools/call via MCP
```

## Fase 4 — 4 agen lengkap + Router LLM dengan fallback

**Alur penuh:** `Jalankan Rencana Lengkap` → Executor menjalankan tiap
langkah tool (masing-masing minta persetujuan Bos) → Analyst memverifikasi
temuan dari output tool (hanya port terbuka berbukti yang jadi temuan;
tanpa data versi, tidak ada klaim CVE) → Reporter menulis draf laporan
format HackerOne ke Kotak Masuk (bisa diedit, lalu **Setujui & Kirim** —
Fase 4 masih simulasi pengiriman, tercatat di audit log).

**Router fallback (nyata, bukan sekadar desain):** tiap agen punya urutan
provider dari `TEAM.modelPriority` (`src/llm/agentModels.ts`): Planner
Gemini → Ollama, Analyst DeepSeek → Ollama, Reporter Claude → Gemini →
Ollama. Provider Gemini/DeepSeek/Claude kini sungguhan (fetch REST, tanpa
SDK baru) dan butuh key dari Pengaturan; tanpa key / rate limit / error,
router otomatis mencoba cadangan berikutnya. Kalau semua LLM gagal,
Analyst memakai aturan lokal (port database terekspos = high, dsb. dengan
confidence low + catatan verifikasi manual) dan Reporter memakai template
Markdown — pipeline tetap menghasilkan draf.

```bash
npm run build
npm run verify:phase4   # pipeline penuh: stub LLM + MCP + nmap sungguhan
```

## Fase 5 — Nuclei + SQLMap + HackerOne

**Tiga tool ofensif, satu pintu persetujuan.** MCP kini menyediakan
`run_nmap`, `run_nuclei`, dan `run_sqlmap` (daftar tool terverifikasi
saat aplikasi start). Executor menjalankan ketiganya dengan pola yang
sama: validasi argumen → dialog persetujuan Bos → approvalToken sekali
pakai yang terikat tool+target+args → runner `spawn` (stdin ditutup —
Nuclei menunggu stdin terbuka selamanya kalau tidak ditutup).

- **Nuclei** (`src/tools/nuclei.ts`, `electron/mcp/nuclei.ts`): target
  URL http(s), template dari ID bawaan (`http/technologies`, default)
  atau path `.yaml` absolut — template dibawa lewat `PlanStep.templates`,
  jadi rencana bisa memakai template kustom. Output JSONL di-parse jadi
  temuan terstruktur (template-id, severity, matched-at). Timeout 180 dtk.
- **SQLMap** (`src/tools/sqlmap.ts`, `electron/mcp/sqlmap.ts`): hanya
  parameter GET, level/risk dikunci 1, `--batch`, satu thread — tanpa
  `--dump`/`--os-shell`/flag destruktif. Output di-parse: blok
  `Parameter: x (GET)` + `Type:` + `Title:`; "not injectable" dicatat
  Analyst sebagai discarded, bukan temuan. Timeout 300 dtk.
- **Analyst** kini memverifikasi ketiga sumber: port terbuka (nmap),
  template match (Nuclei, confidence medium), dan parameter rentan
  (sqlmap, high). Fallback lokal mencakup ketiganya.
- **HackerOne** (`electron/integrations/hackerone.ts`): `POST
  /v1/hackers/reports` (Hacker API v1, Basic auth API username + token,
  JSON:API `team_handle/title/vulnerability_information/impact/
  severity_rating`). Kredensial disimpan terenkripsi di KeyVault
  (provider `hackerone`) sebagai JSON — token tidak pernah ke renderer
  atau ke log. UI: kartu HackerOne di Pengaturan + tombol "Kirim ke
  HackerOne" di Kotak Masuk (butuh team_handle program). Pengiriman
  sungguhan butuh akun + token HackerOne asli; di sandbox diverifikasi
  melawan server stub lokal (bentuk payload + auth + respons 201).
- **Setup tool** (sandbox/VM baru): `scripts/setup-tools.sh` memasang
  nmap (apt), nuclei v3.11.1 (GitHub release), sqlmap (pip). Instalasi
  di luar `~` hilang saat VM diganti — jalankan ulang bila verifikasi
  mengeluh "tidak terpasang".

```bash
npm run build
npm run verify:phase5   # nmap + nuclei + sqlmap sungguhan + stub HackerOne
```

## Fase 6 — Scope Program + Template Nuclei Bawaan

**Scope program** (`src/scope/scope.ts`, `electron/scopeStore.ts`):
file `scope.json` di data aplikasi (mode 0600) berisi daftar program —
handle, domain (`example.com` atau `*.example.com`), tool yang diizinkan,
catatan. Aturan: localhost + IP privat selalu diizinkan (pengujian lokal);
domain publik hanya diizinkan bila ada program yang mengizinkan host+tool
itu. Gerbang scope ada di main process, SEBELUM persetujuan diminta:
langkah di luar scope tidak pernah sampai ke dialog persetujuan, apalagi
ke tool — di `request-tool-run` ditolak dengan pesan jelas, di
`run-full-scan` langkahnya berstatus `denied` dan dicatat
`tool.blocked_out_of_scope` di audit log. Rencana dari Planner membawa
info scope per langkah (lokal / program X / di luar scope) dan UI
menampilkan badge-nya + menonaktifkan tombol "Jalankan" untuk langkah
di luar scope. Handle program dipakai juga sebagai team_handle HackerOne.

**Template Nuclei bawaan** (`templates/nuclei/http/`): tiga template
disertakan di repo — `http/technologies` (info, header Server/X-Powered-By),
`http/missing-security-headers` (medium, ketiga header keamanan tidak ada),
`http/exposed-git-config` (high, `/.git/config` terbaca). Runner Nuclei
memetakan ID template ke file bawaan (`resolveTemplateArg`); ID yang
tidak ada di sini diteruskan ke Nuclei (direktori template-nya sendiri).
Lokasi bisa ditimpa env `NUCLEI_TEMPLATES_DIR`. Template divalidasi
dengan `nuclei -validate` (catatan: ID template tidak boleh mengandung
`/`, jadi ID-nya `http-technologies` dst; argumen `-t`-nya tetap
`http/technologies`).

```bash
npm run build
npm run verify:phase6   # 3 template bawaan sungguhan + regresi nmap
```

## Fase 7 — Template Nuclei Resmi + Ekspor/Impor Scope

**Template resmi** (`electron/mcp/nuclei.ts`): tombol "Unduh Template
Resmi" di Pengaturan menjalankan `nuclei -update-templates` (timeout
10 menit, satu unduhan dalam satu waktu, dicatat `templates.updated`).
Lokasi resmi dibaca dari `~/.config/nuclei/.templates-config.json`
(kunci `nuclei-templates-directory`, default `~/nuclei-templates`) —
bukan `~/.config/nuclei/templates`. Status menampilkan jumlah template
bawaan vs resmi + versi resmi + tanggal update terakhir. Resolusi
`-t` kini: **resmi didahulukan** (file `<resmi>/<id>.yaml` atau
direktori `<resmi>/<id>` — mis. `http/technologies` resmi = 806 template
tech-detect), lalu bawaan, lalu diteruskan apa adanya. Di sandbox:
14.655 template resmi v10.5.4 (~85 MB) sudah terunduh dan terverifikasi.

**Ekspor/impor scope** (main + preload + UI): "Ekspor Scope" membuka
dialog simpan sistem (`bountyswarm-scope.json`); "Impor Scope" membuka
dialog buka file — isi divalidasi penuh (`validateScopeFile`) sebelum
menimpa `scope.json`; file bukan JSON / scope tidak valid ditolak dengan
pesan jelas. Keduanya dicatat di audit log (`scope.exported` /
`scope.imported`).

```bash
npm run build
npm run verify:phase7   # resolusi resmi > bawaan + Nuclei resmi sungguhan
```

## Fase 8 — Lampiran HackerOne + Riwayat Scan

**Lampiran** (`electron/integrations/hackerone.ts`, docs resmi Hacker
API v1): alurnya tiga langkah — (1) buat report intent
(`POST /v1/hackers/report_intents`, butuh program mengaktifkan Report
Assistant), (2) unggah file ke intent (`POST .../attachments`,
multipart `files[]`, maks 5 file × 10 MB — batas penjaga BountySwarm),
(3) kirim laporan langsung (`POST /v1/hackers/reports`) dengan
`attachment_ids` (atribut baru sejak Jul 2026) + referensi `{F<id>}`
di markdown supaya lampiran tampil inline. Intent tidak pernah
di-submit — hanya kendaraan upload. **Severity tetap terkirim**
(berbeda dengan alur submit-intent yang kehilangan severity).
Bila pembuatan intent gagal, laporan tetap dikirim tanpa lampiran dan
hasilnya mencatat itu (`attachmentsSkipped`). UI: "Tambah Lampiran"
(dialog sistem) di Kotak Masuk; hasil kirim melaporkan berapa lampiran
yang terkirim.

**Riwayat scan** (`src/history/scanHistory.ts`,
`electron/scanHistory.ts`): setiap full-scan yang selesai tercatat di
`<userData>/scans.json` (mode 0600, maks 100 entri, draf laporan
dipotong 20.000 karakter; raw output tool tidak disimpan). UI "Riwayat
Scan": daftar scan (tanggal, target, program, jumlah temuan), detail
per scan, hapus satu entri, dan **bandingkan dua scan** — baru / hilang
/ tetap berdasarkan judul temuan yang dinormalisasi (catatan: judul
dibuat LLM, jadi perubahan kata-kata tercatat sebagai baru + hilang).

```bash
npm run build
npm run verify:phase8   # stub HackerOne + store riwayat + diff
```

## Fase 9 — Notifikasi Scan Selesai + Ekspor Laporan

**Notifikasi** (`electron/main.ts`, `electron/settingsStore.ts`):
notifikasi OS (Electron `Notification`) muncul saat full-scan selesai
— target, jumlah temuan terverifikasi, severity tertinggi; klik
notifikasi memfokuskan jendela. Bisa dimatikan di Pengaturan →
Notifikasi (tersimpan di `<userData>/settings.json`, default aktif).
Dicatat di audit log (`notification.shown`).

**Ekspor laporan** (`src/reports/markdownToHtml.ts`,
`electron/reportExport.ts`): tombol **Ekspor Markdown** / **Ekspor
PDF** di Kotak Masuk dan di detail tiap entri Riwayat Scan (dialog
simpan sistem; nama file dibuat aman dari judul laporan). PDF dirender
dari HTML lewat `webContents.printToPDF()` bawaan Electron (A4,
jendela tersembunyi, dihancurkan setelah selesai — tanpa dependensi).
Konverter Markdown→HTML sengaja minimal (heading, bold/italic, code,
list, link http(s)) dan meng-escape semua HTML mentah — tautan
`javascript:` dilucuti jadi teks biasa, tidak pernah jadi link.

```bash
npm run build
npm run verify:phase9   # converter + settings store + tulis file md
```

## Fase 10 — Mode Gelap + Statistik Temuan

**Tema** (`src/ui/styles.css`, `electron/settingsStore.ts`):
pilihan di Pengaturan → Tampilan: **Sistem** (ikut preferensi OS,
berubah otomatis saat OS berganti), **Gelap**, **Terang** — tersimpan
di `settings.json`, diterapkan lewat `documentElement.dataset.theme`.
Kedua tema didefinisikan penuh sebagai variabel CSS (terang adalah
default `:root`; gelap `[data-theme="dark"]`), termasuk warna danger
dan banner peringatan — tidak ada lagi warna gelap hardcode di input,
`pre`, atau `.raw`.

**Statistik** (`src/history/stats.ts`, kartu "Statistik Temuan" di UI):
dihitung dari riwayat scan yang sudah ada — total scan, total temuan,
rata-rata temuan/scan, distribusi severity (bar), per program, per
target (10 teratas), **temuan berulang** (judul yang sama di ≥2 scan,
case-insensitive, sekali per scan), dan tren 10 scan terakhir. Tidak
ada data baru yang dikumpulkan.

```bash
npm run build
npm run verify:phase10  # statistik + tema + settings store
```

## Fase 11 — Jadwal Scan Berkala

**Jadwal** (`src/schedules/schedules.ts`, `electron/schedulesStore.ts`):
jadwal tersimpan di `<userData>/schedules.json` (mode 0600) — nama,
target, tool terkunci (nmap/nuclei/sqlmap), frekuensi harian/mingguan,
jam (waktu lokal), hari untuk mingguan, aktif/nonaktif. Main process
memeriksa tiap 60 detik; jadwal yang jatuh tempo dijalankan lewat
pipeline full-scan yang sama (Executor → Analyst → Reporter) dan
tercatat di riwayat dengan penanda "terjadwal".

**Persetujuan (keputusan keamanan):** membuat/mengaktifkan jadwal
ADALAH persetujuan Bos untuk scan berkala itu. Saat run, main process
menerbitkan token approval sekali pakai dari ApprovalStore — tetap
terikat tool+target+args dan tetap diverifikasi server MCP persis
seperti persetujuan interaktif. Tidak ada target/tool baru tanpa
persetujuan baru; scope gate tetap berlaku per langkah.

**Batasan jujur:** jadwal HANYA berjalan saat aplikasi terbuka (tidak
ada daemon latar). Bila aplikasi tutup saat jam jadwal, run terjadi
sekali saat aplikasi dibuka kembali (catch-up satu kali, bukan
berulang). Bila satu pipeline sedang berjalan, run terjadwal dilewati
dan dicatat (`schedule.skipped`), bukan diantre.

```bash
npm run build
npm run verify:phase11  # next-run harian/mingguan + due + langkah + store
```

## Fase 12 — Ringkasan Mingguan

**Ringkasan** (`src/history/weeklySummary.ts`, kartu "Ringkasan
Mingguan" di UI): membandingkan **7 hari terakhir vs 7 hari
sebelumnya** (jendela bergulir, bukan minggu kalender — supaya selalu
bermakna meski aplikasi dibuka tidak teratur). Isinya: jumlah scan dan
temuan beserta selisihnya, distribusi severity minggu ini, **temuan
baru** (ada minggu ini, tidak ada minggu lalu), **tidak muncul lagi**,
**masih ada/berulang**, target teratas, dan scan+temuan per hari.
Tombol **Ekspor Ringkasan (Markdown)** memakai IPC export-report
Fase 9 yang sudah ada — tidak ada IPC baru.

```bash
npm run build
npm run verify:phase12  # ringkasan + markdown dari riwayat fixture
```

## Fase 13 — Pintasan Keyboard

**Pintasan** (`src/ui/shortcuts.ts`, listener di `App.tsx`):

| Pintasan | Fungsi |
| --- | --- |
| Ctrl/⌘+K | Fokus ke kotak perintah |
| Ctrl/⌘+Enter | Kirim perintah ke Planner |
| Ctrl/⌘+Shift+S | Jalankan Rencana Lengkap |
| Ctrl/⌘+E | Ekspor draf laporan (Markdown) |
| ? | Tampilkan/sembunyikan daftar pintasan (Esc menutup) |

Tombol **"? Pintasan"** di header membuka daftar yang sama (dirender
dari satu daftar `SHORTCUTS` — tidak ada duplikasi). Aturan keamanan:
pintasan **dimatikan saat dialog persetujuan terbuka** (keputusan
persetujuan tidak boleh dipicu dari keyboard), dan saat mengetik hanya
Ctrl/⌘+Enter dan Ctrl/⌘+K yang aktif. Jalankan Rencana Lengkap via
pintasan tetap meminta persetujuan per langkah seperti biasa.

```bash
npm run build
npm run verify:phase13  # pencocokan tombol + integrasi App
```

## Fase 14 — Ekspor Riwayat Scan ke CSV

**Ekspor** (`src/history/csvExport.ts`, IPC `bounty:export-history-csv`):
tombol **"Ekspor Riwayat (CSV)"** di Riwayat Scan menulis seluruh
riwayat (`scans.json`, maks 100 entri) ke file CSV lewat dialog simpan
sistem (nama default `bountyswarm-riwayat-YYYY-MM-DD.csv`). Satu baris
per temuan (`jenis=finding`) dan per temuan yang disaring
(`jenis=discarded`, beserta alasannya); scan tanpa temuan tetap muncul
satu baris dengan kolom temuan kosong. Kolom: scan_id, tanggal (ISO
8601), target, program, terjadwal (ya/tidak), sumber, tool, target
langkah, status langkah, jenis, temuan, severity, confidence, alasan
disaring. Quoting mengikuti RFC 4180 (field berisi koma/kutip/newline
dibungkus `"..."` dengan kutip digandakan). Ekspor dicatat di audit
log (`history.exported`).

```bash
npm run build
npm run verify:phase14  # CSV dari riwayat fixture + IPC
```

## Fase 15 — Pencarian di Riwayat

**Pencarian** (`src/history/searchHistory.ts`, bar pencarian di Riwayat
Scan): teks dicocokkan case-insensitive di target, program, judul
temuan, judul yang disaring, dan isi draf laporan — tiap kata (dipisah
spasi) harus muncul (AND). Filter: severity (entri punya ≥1 temuan
severity itu), program (handle atau "(lokal)"), dan "Terjadwal saja".
Tombol `/` memfokuskan kotak pencarian (pintasan baru di Fase 13).
Perbandingan dua scan dan ekspor CSV mengikuti hasil yang terfilter —
tombol ekspor berubah menjadi "Ekspor Hasil Pencarian (CSV)" saat ada
filter aktif (IPC Fase 14 menerima daftar ID opsional).

```bash
npm run build
npm run verify:phase15  # pencarian + filter + ekspor terfilter
```

## Fase 16 — Mode Fokus (Sembunyikan Panel)

**Mode fokus** (`AppSettings.focusMode`, tersimpan di
`settings.json`): tombol **"Mode Fokus"** di header (atau pintasan
Ctrl/⌘+Shift+F, atau Esc untuk keluar) menyembunyikan 5 panel
sekunder — Riwayat Scan, Statistik Temuan, Ringkasan Mingguan, Jadwal
Scan Berkala, dan Pengaturan — sehingga yang tersisa hanya Dasbor
Perintah dan Kotak Masuk Laporan. Bar penjelas muncul di bawah header
selama mode fokus aktif. Pilihan mode fokus tersimpan dan bertahan
saat aplikasi dibuka lagi. Pintasan tercatat di daftar pintasan (`?`).

```bash
npm run build
npm run verify:phase16  # settings focusMode + struktur UI
```

## Fase 17 — Paket Rilis (Installer)

**Paket rilis** (`electron-builder.yml`, `build/icon.png`,
electron-builder 26.18.0):

```bash
npm run dist      # Linux: AppImage + .deb → release/
npm run dist:win  # Windows: NSIS — jalankan di Windows (atau wine)
npm run dist:mac  # macOS: DMG — jalankan di macOS
```

- Identitas: `id.mybooam.bountyswarm`, produk `BountySwarm` 0.1.0,
  homepage `https://mybooam.my.id`. Hanya `dist-electron/`,
  `dist-renderer/`, dan `package.json` yang dikemas (React sudah
  di-bundle Vite; tanpa dependensi runtime).
- Ikon `build/icon.png` 512×512.
- **Tanpa code signing** (aplikasi lokal): Windows/macOS akan
  menampilkan peringatan SmartScreen/Gatekeeper saat pertama dibuka —
  normal untuk aplikasi tanpa sertifikat.
- `npm run verify:phase17` memeriksa konfigurasi + keberadaan hasil
  build di `release/`.
- **Rebuild 2026-12-06 ~13:23 WIB:** paket dibangun ulang dari kode
  terbaru (Fase 21–30 ikut di dalamnya) — AppImage 118.084.867 byte
  (~113 MB) + .deb 91.517.560 byte (~87 MB), `latest-linux.yml`
  diperbarui (releaseDate 2026-12-06T06:23:48Z). Isi asar diperiksa
  mengandung penanda fase baru (`prefers-contrast`, `CodedError`,
  `FONT_SIZE_PX`, `bountyswarm-theme`, `panelThemes`) dan AppImage
  lolos smoke test (app.start baru di audit log, 3 tool MCP
  terverifikasi).
- **Repo & rilis pertama 2026-12-06 ~14:07 WIB:** repo
  [mybooam/bountyswarm](https://github.com/mybooam/bountyswarm)
  (publik) berisi commit awal `c35d533` (152 file); rilis
  [v0.1.0](https://github.com/mybooam/bountyswarm/releases/tag/v0.1.0)
  membawa ketiga aset (AppImage + .deb + `latest-linux.yml`) —
  `latest-linux.yml` terverifikasi identik dengan file lokal, jadi
  auto-update (electron-updater) kini hidup. Rilis dibuat via API;
  aset diunggah lewat browser karena upload GitHub (`uploads.github.com`)
  berada di luar jangkauan token API.

## Fase 18 — Cadangan & Pulihkan Data

**Cadangan** (`src/backup/backup.ts`, `electron/backupStore.ts`,
IPC `bounty:export-backup` / `bounty:import-backup`): tombol
**"Cadangkan Data (JSON)"** dan **"Pulihkan dari Cadangan…"** di
Pengaturan → Cadangan Data. Satu file JSON
(`bountyswarm-cadangan-YYYY-MM-DD.json`) berisi scope program,
riwayat scan, jadwal, pengaturan, dan audit log (5000 baris terakhir).

- **Kunci API TIDAK ikut dicadangkan** — `keys.enc.json` terikat ke
  keyring mesin ini (safeStorage) dan tidak bisa dipulihkan di mesin
  lain. Di mesin baru, simpan ulang key di Pengaturan.
- **Pemulihan semua-atau-tidak-sama-sekali:** semua bagian divalidasi
  dulu (scope, riwayat, jadwal, pengaturan, audit log); bila satu
  bagian tidak valid, tidak ada yang ditulis dan pesannya menyebut
  bagian yang bermasalah. File yang hilang di mesin baru dianggap
  kosong (normal), file yang rusak memunculkan peringatan saat
  mencadangkan.
- Baris audit dari cadangan **ditambahkan** ke log yang ada (duplikat
  dilewati), bukan mengganti — jejak audit tidak pernah hilang.
  Pemulihan dicatat (`backup.restored`) dan panel langsung dimuat
  ulang.

```bash
npm run build
npm run verify:phase18  # validasi cadangan + store roundtrip + IPC
```

## Fase 19 — Detail Temuan (Modal)

**Detail temuan** (`src/history/findingDetail.ts`, modal di
`src/ui/App.tsx`): tiap baris temuan — di Kotak Masuk Laporan maupun
di detail Riwayat Scan — punya tombol **"Lihat temuan"** yang membuka
modal berisi:

- Judul + severity + confidence
- Konteks scan: target, program, tanggal, terjadwal, sumber analisis,
  tool yang dipakai
- **Bukti**, **Reproduksi**, dan **Rekomendasi** (masing-masing hanya
  bila ada isinya)
- Tombol **"Salin temuan"** — menyalin seluruh isi ke clipboard
  (format teks oleh `formatFindingCopy`)

Modal ditutup dengan Esc, tombol Tutup, atau klik di luar modal.
Temuan dari Riwayat hanya menyimpan judul/severity/confidence
(`ScanFinding`) — bagian bukti/reproduksi/rekomendasi dihilangkan
di modal, bukan diisi tebakan.

```bash
npm run build
npm run verify:phase19  # teks salinan + struktur modal
```

## Fase 20 — Update Otomatis

**Update otomatis** (`electron-updater` 6.8.11, `src/updates/updateState.ts`,
IPC `bounty:check-for-updates` / `download-update` / `install-update`,
seksi Pengaturan → Pembaruan Aplikasi): kanal rilis = GitHub Releases
`mybooam/bountyswarm` (lihat `publish:` di `electron-builder.yml`).

- **Boss-first:** pemeriksaan otomatis saat aplikasi dibuka (bisa
  dimatikan di Pengaturan), tetapi unduhan dan pemasangan TIDAK
  pernah berjalan sendiri — Bos menekan "Unduh Pembaruan", lalu
  "Pasang & Restart". `autoDownload` dan `autoInstallOnAppQuit`
  mati di kode.
- Status (idle → checking → available → downloading → downloaded /
  up-to-date / error) dipegang main process dan didorong ke renderer
  lewat event; audit mencatat `update.available`,
  `update.downloaded`, `update.installed`, `update.check_failed`.
- **Repo rilis BELUM ADA** — buat repo GitHub `mybooam/bountyswarm`,
  lalu terbitkan rilis pertama: `npm run dist:publish` (butuh
  `GH_TOKEN` di environment) mengunggah AppImage/.deb +
  `latest-linux.yml` ke GitHub Releases. Sampai saat itu pemeriksaan
  gagal dengan pesan yang jelas dan tidak mengganggu apa pun.
- `npm run dist` / `dist:win` / `dist:mac` TIDAK pernah mengunggah
  (flag `-p never` eksplisit); `latest-linux.yml` tetap dihasilkan
  di `release/` sebagai file kanal rilis.

```bash
npm run build
npm run verify:phase20  # state machine + wiring + kanal rilis
```

## Fase 21 — Ekspor Audit Log

**Ekspor audit log** (`src/security/auditExport.ts`, IPC
`bounty:get-audit-log-info` / `bounty:export-audit-log`, seksi
Pengaturan → Audit Log): panel menampilkan jumlah baris + rentang
waktu log, lalu dua tombol ekspor:

- **JSONL** (`bountyswarm-audit-YYYY-MM-DD.jsonl`) — satu baris JSON
  per kejadian, salinan paling setia dari `logs/audit.log`.
- **CSV** (`bountyswarm-audit-YYYY-MM-DD.csv`) — kolom
  `ts,event,detail` (detail = JSON dalam satu field, RFC 4180),
  enak dibuka di spreadsheet.

Mengekspor tidak mengubah atau menghapus log di aplikasi (tidak ada
tombol hapus log — jejak audit bersifat append-only). Baris yang
tidak bisa diparse dilewati dan jumlahnya dilaporkan. Ekspor
sendiri dicatat di audit log (`audit.exported`).

```bash
npm run build
npm run verify:phase21  # format ekspor + integrasi store
```

## Fase 22 — Impor dari HackerOne

**Impor laporan HackerOne** (`electron/integrations/hackerone.ts`:
`listMyReports` / `parseMyReportsPage`, store
`electron/hackeroneReportsStore.ts`, IPC
`bounty:get-hackerone-reports` / `bounty:import-hackerone-reports`
/ `bounty:open-hackerone-report`, kartu Laporan HackerOne di UI):
satu tombol **Impor dari HackerOne** menarik laporan yang Bos
kirim sendiri lewat `GET /v1/hackers/me/reports` (Basic auth
dengan kredensial yang sama seperti pengiriman — tombol nonaktif
bila kredensial belum disimpan). Diambil maks 4 halaman × 25
(100 laporan terbaru), dideduplikasi per ID, diurutkan terbaru
dulu, dan disimpan di `<userData>/hackerone-reports.json`
(mode 0600) sehingga bisa dilihat tanpa koneksi.

Per laporan: judul, state (new/triaged/needs-more-info/resolved/
not-applicable/informative/duplicate/spam), severity, program,
tanggal kirim, dan tombol **Buka ↗** ke
`hackerone.com/reports/<id>`. Tautan dibuka lewat
`shell.openExternal` di main dengan allowlist ketat
(`^https://hackerone\.com/reports/\d+$`) — renderer tetap tidak
bisa membuka jendela (`setWindowOpenHandler` deny). Filter state
di atas daftar.

Catatan jujur: `total_awarded_amount` disimpan bila API
mengembalikannya, tapi **tidak ditampilkan** di UI v1 — satuannya
(dolar vs sen) belum terverifikasi. Impor sungguhan butuh
kredensial HackerOne asli Bos; di sandbox endpoint sudah
dipastikan hidup (probe tanpa auth → HTTP 401).

```bash
npm run build
npm run verify:phase22  # parse + paginasi + store + probe endpoint
```

## Fase 23 — Mode Terang/Gelap Per-Panel

**Tema per-panel** (`src/ui/panelThemes.ts`, `AppSettings.panelThemes`,
CSS `.card-head`): tiap dari 8 kartu — Dasbor Perintah, Panel
Status Tim (+ Kotak Masuk), Riwayat Scan, Laporan HackerOne,
Statistik Temuan, Ringkasan Mingguan, Jadwal Scan Berkala,
Pengaturan — punya tombol **Tema: Ikut tema / Gelap / Terang** di
headernya. Sekali klik memutar ikut tema → gelap → terang;
pilihan tersimpan di `settings.json` (dan ikut tercadangkan di
file backup Fase 18; cadangan lama tanpa field ini dipulihkan
dengan default `{}`).

Cara kerjanya: section yang temanya di-override membawa atribut
`data-theme="dark"` / `"light"` sendiri. Selektor CSS tema sudah
berupa `[data-theme="dark"]` (berlaku untuk elemen apa pun, bukan
hanya `<html>`), jadi variabel warna kartu itu diwariskan ke semua
isinya — modal dan header tetap mengikuti tema global. Panel yang
disembunyikan mode fokus tetap menyimpan temanya.

```bash
npm run build
npm run verify:phase23  # putaran tema + 8 section + store
```

## Fase 24 — Multi-bahasa Indonesia/Inggris

**Kamus i18n** (`src/i18n/strings.ts`, 433 kunci per bahasa):
fungsi `t(lang, kunci, params)` dengan interpolasi `{var}` dan
plural sederhana (`"1 laporan|{n} laporan"` dipilih dari
`params.n`); fallback kunci hilang di EN → nilai ID, hilang di
keduanya → kuncinya. `localeFor(lang)` → `id-ID`/`en-US` untuk
semua `toLocaleString`/`toLocaleDateString` (tidak ada lagi
literal `'id-ID'` di `App.tsx`).

**Switcher bahasa** di header: dua tombol kecil **ID** / **EN**
(`aria-pressed`, yang aktif `disabled`), memanggil
`changeLanguage` yang menyimpan via `saveSettings` seperti
`changeTheme`; `document.documentElement.lang` ikut diubah.
Bahasa tersimpan di `AppSettings.language` (default `'id'`) dan
di `BackupSettings` (cadangan lama tanpa field → `'id'`).

Modul pembantu ikut berparam bahasa (default `'id'` supaya
pemanggil lama tetap jalan): `shortcuts.ts` (`description` →
`descriptionKey`, kunci `shortcuts.desc.*`),
`formatUpdateStatus(state, lang)`,
`weeklySummaryMarkdown(summary, lang)`,
`formatFindingCopy(finding, ctx, lang)`,
`panelThemeLabel(theme, lang)` + `panelLabel(id, lang)`
(menggantikan konstanta `PANEL_LABELS`).

**Tetap Bahasa Indonesia di fase ini** (batasan): pesan error
dari main process (dilempar lewat IPC), teks perintah contoh
awal, isi laporan yang dihasilkan LLM/template, dan teks bukti
temuan (data pengguna).

```bash
npm run build
npm run verify:phase24  # paritas kamus + fallback + plural + UI
```

## Fase 25 — Pesan error main process bilingual

**Katalog error** (`src/i18n/errors.ts`, 177 kode per bahasa,
terpisah dari kamus UI): `ErrorCode` (union kode per kelompok
modul — `scope.*`, `h1.*`, `mcp.*`, `tool.*`, `backup.*`,
`schedule.*`, `nmap.*`, `nuclei.*`, `sqlmap.*`, `executor.*`,
`settings.*`, `history.*`, `reports.*`, `update.*`,
`command.*`, `generic.*`); `errorMessage(kode, lang, params)`
dengan interpolasi `{var}`; fallback kode tak dikenal →
kodenya sendiri; `CodedError extends Error { code, params }`
(pesan bawaan = teks Indonesia); `translateIpcError(e, lang)`.

**Isi katalog Indonesia = pesan lama VERBATIM** (dengan
`{params}` di tempat interpolasi) — semua 259 tes lama lolos
tanpa perubahan. Label aksi HackerOne (`intent`/`upload`/
`import`) diterjemahkan di dalam template `{action}`.

**Main** (`electron/main.ts`): `currentLang` module-level,
diisi saat settings dimuat di startup, diperbarui di
`bounty:save-settings` dan `bounty:import-backup`; wrapper
`ipc(channel, fn)` membungkus semua 42 `ipcMain.handle` —
CodedError diterjemahkan ke bahasa aktif sebelum sampai ke
renderer, error lain diteruskan apa adanya. Modul main-side
melempar CodedError: validator murni (`tools/*`, `scope.ts`,
`schedules.ts`, `backup.ts` — `validateBackupFile` menerima
`lang` dan menerjemahkan daftar errornya), store
(`settingsStore`, `schedulesStore`, `scanHistory`,
`backupStore`, `hackeroneReportsStore`, `scopeStore`),
`HackerOneError`/`McpClientError`/`NmapError`/`NucleiError`/
`SqlmapError` kini extend `CodedError` (`instanceof` lama
tetap lolos). Notifikasi OS full-scan, teks tahap pipeline,
catatan rencana Planner, judul langkah tool, judul dialog
native, dan alasan lampiran dilewati ikut diterjemahkan via
kunci baru di `strings.ts`.

**Jembatan kode MCP** (keterbatasan yang ditemukan saat
inventaris): server MCP mengembalikan `{error: e.message}`
JSON, sehingga kode error hilang di perjalanan. Kini server
mengirim `{error, code?, params?}`, client membangun ulang
`CodedError`, dan `runExecutorStep(step, deps, lang='id')`
menerjemahkan error tool ke bahasa aktif sebelum masuk ke
hasil Executor.

**Tetap Bahasa Indonesia** (sengaja): audit log (catatan,
bukan UI), isi laporan/bukti temuan (data pengguna), teks
perintah contoh awal, pesan KeyVault (sudah Inggris),
error provider LLM (jalur fallback internal), error parse
Planner (fallback template), dan pesan validasi MCP
`-32602` yang bukan CodedError.

```bash
npm run build
npm run verify:phase25  # paritas katalog + tanpa throw ID di modul user-facing + currentLang + IPC
```

## Fase 26 — Tema Kustom (Warna Aksen)

**Warna aksen** (`src/ui/accentColors.ts`, `AppSettings.accent`):
di Pengaturan → Tampilan → Warna Aksen, Bos bisa memilih salah
satu dari 6 preset — Biru (default), Hijau, Ungu, Oranye, Merah,
Teal — atau warna bebas lewat color-picker ("Kustom"). Aksen
mengubah variabel CSS `--accent` saja (tombol, link, status kerja,
bilah grafik); variabel warna lain tidak disentuh. Tiap preset
punya pasangan hex terang+gelap; untuk warna kustom, varian
gelapnya diturunkan otomatis dengan `lightenHex(hex, 0.3)`.
Pilihan tersimpan di `settings.json` dan ikut tercadangkan di
file backup (cadangan lama tanpa field ini dipulihkan dengan
preset biru). Tombol "Kembalikan ke default" mengembalikan
aksen ke biru. Tema per-panel (Fase 23) tidak diubah — aksen
bersifat global dan diwariskan ke panel lewat variabel CSS.

Catatan: warna kustom yang kontrasnya buruk adalah pilihan Bos —
tidak ada validator kontras di fase ini; bila teks tombol sulit
dibaca, pilih preset atau warna yang lebih gelap.

```bash
npm run build
npm run verify:phase26  # preset + resolve + store + UI + CSS
```

## Fase 27 — Ekspor/Impor Tema

**File tema** (`src/theme/themeFile.ts`, IPC
`bounty:export-theme` / `bounty:import-theme`): satu file JSON
(`bountyswarm-theme-YYYY-MM-DD.json`, `{app, kind:'theme',
version:1, exportedAt, theme:{theme, accent, panelThemes}}`)
untuk berbagi kombinasi tampilan antar mesin. Isinya tampilan
SAJA — tema global, aksen, tema per-panel. Bahasa SENGAJA
tidak ikut (bukan visual), begitu pula API key, scope, riwayat,
dan jadwal (itu urusan file cadangan Fase 18).

Impor bersifat atomic seperti restore backup: seluruh isi
divalidasi dulu (`validateThemeFile`, tidak pernah throw,
error terkumpul dan diterjemahkan ke bahasa aktif via 9 kode
`theme.*` di `src/i18n/errors.ts`); bila ada yang tidak valid,
tidak ada yang ditulis. Field tampilan yang hilang mendapat
default (tema 'system', aksen preset biru, panelThemes `{}`).
Impor yang berhasil langsung menerapkan tema tanpa restart;
ekspor/impor dicatat di audit log (`theme.exported`,
`theme.imported`, `theme.import_failed`). Dialog dibatalkan
bukan error.

```bash
npm run build
npm run verify:phase27  # roundtrip + validasi + IPC + UI + i18n
```

## Fase 28 — Mode Kontras Tinggi

**Mode kontras tinggi** (`AppSettings.highContrast`,
`src/ui/highContrast.ts`, CSS `[data-contrast="high"]`):
toggle checkbox di Pengaturan → Tampilan. Border kartu/tombol/
input jadi 2px, outline fokus 3px solid, dan semua pasangan
teks/latar lolos WCAG AA (≥ 4.5:1) di kedua varian — terang
(min 8.08:1) dan gelap (min 7.57:1). Berlaku untuk tema terang
maupun gelap dan untuk panel dengan `data-theme` sendiri
(Fase 23). Warna aksen kustom (Fase 26) SENGAJA dikesampingkan
saat HC aktif — aksesibilitas di atas pilihan aksen.

Satu pengecualian yang ditangani eksplisit: teks tombol putih
di atas aksen terang varian gelap (#7ab8ff) hanya ~2.1:1, jadi
tombol di HC gelap memakai teks hitam (~10.1:1). Palet HC
hidup di `src/ui/highContrast.ts` sebagai satu-satunya sumber
nilai; CSS memakai nilai yang sama persis (verify-phase28
memeriksa paritas + menghitung semua rasio dari palet).

Pilihan tersimpan di `settings.json` (dan ikut tercadangkan
di file backup Fase 18; cadangan lama tanpa field ini
dipulihkan dengan default `false`), ikut dibawa file tema
Fase 27 (`theme.highContrast`, opsional; hilang → `false`).
Tanpa deteksi otomatis `prefers-contrast` OS di fase ini
(toggle manual saja). HC tidak mengubah layout, ukuran font,
atau perilaku — hanya warna + ketebalan border/outline.

```bash
npm run build
npm run verify:phase28  # rasio WCAG AA + paritas CSS + store + UI
```

## Fase 29 — Ukuran Font

**Ukuran font aplikasi** (`AppSettings.fontSize`,
`src/ui/fontSize.ts`): empat preset di Pengaturan → Tampilan —
Kecil (14), Sedang (16), Besar (18), Sangat besar (20) — sebagai
ukuran font root (px). Semua deklarasi `font-size` di
`styles.css` sudah dikonversi ke rem berbasis 16 (25 deklarasi:
1.75rem/1rem/0.875rem/0.8125rem/0.75rem/0.6875rem), jadi
mengubah root menskalakan seluruh huruf aplikasi; padding,
margin, dan border tetap px dan layout tidak berubah. Radio
yang dipilih ikut membesar — itu pratinjau langsungnya.

Pilihan tersimpan di `settings.json` (dan ikut tercadangkan di
file backup Fase 18; cadangan lama tanpa field ini dipulihkan
dengan default `'medium'`), ikut dibawa file tema Fase 27
(`theme.fontSize`, opsional; hilang → `'medium'`; nilai tak
valid menolak file dengan kode `theme.invalidFontSize`).
Pengecualian yang sah: `src/reports/markdownToHtml.ts` masih
memakai px — itu dokumen cetak terpisah untuk ekspor PDF,
bukan UI aplikasi, dan tidak terpengaruh font-size root
jendela utama. Tidak ada zoom halaman, slider bebas, atau
pintasan keyboard baru di fase ini.

```bash
npm run build
npm run verify:phase29  # nol font-size px di CSS + store + tema + UI
```

## Fase 30 — Deteksi prefers-contrast OS

**Kontras tinggi tri-state** (`AppSettings.highContrast`,
`src/ui/highContrast.ts`): pilihan di Pengaturan → Tampilan
kini tiga — **Otomatis (ikut OS)** (default), **Nyala**,
**Mati** — menggantikan checkbox Fase 28. Renderer membaca
`window.matchMedia('(prefers-contrast: more)')` dengan
listener `change`, jadi bila Bos mengubah pengaturan kontras
di OS saat aplikasi terbuka, tampilan ikut berubah langsung
tanpa restart. Di bawah pilihan, tampil status efektifnya:
"Saat ini: aktif (mengikuti OS)" / "aktif (dipaksa nyala)" /
"nonaktif".

Migrasi: nilai boolean lama dimigrasikan saat dibaca —
`true` → `'on'`, `false` → `'auto'` (`false` lama tidak bisa
dibedakan antara "sengaja dimatikan" vs "tidak pernah
diatur"; `auto` hanya mengaktifkan HC bila OS memintanya,
jadi migrasi ini aman). Berlaku sama untuk `settings.json`,
file cadangan, dan file tema (nilai lain tetap menolak file
dengan kode `theme.invalidHighContrast`). Bila OS/browser
tidak mendukung `(prefers-contrast: more)` (matchMedia
selalu false), `auto` berperilaku seperti mati.

```bash
npm run build
npm run verify:phase30  # matriks resolve + migrasi + deteksi OS + UI
```

## Migrasi Tauri — T1 (Scaffold)

**Status: scaffold saja — Electron tetap menjadi aplikasi yang berjalan.**
Tidak ada file di `electron/` atau `src/` yang diubah di fase ini; Tauri
ditambahkan di samping Electron dan baru berisi satu command smoke.

Yang ditambahkan:
- `src-tauri/` — `Cargo.toml` (package `bountyswarm-tauri`, edition 2021,
  `tauri = "2"` + `tauri-build = "2"`), `build.rs`
  (`tauri_build::build()`), `src/main.rs` (satu `#[tauri::command]
  tauri_smoke` → `"ok"`, `Builder` + `invoke_handler`),
  `tauri.conf.json` (identifier `id.mybooam.bountyswarm`,
  `frontendDist: ../dist-renderer`, `devUrl: http://localhost:5173`,
  jendela 1200x800 min 800x600, category Utility), `icons/` dari
  `build/icon.png` (32, 128, 128@2x, icon.ico).
- Versi ter-resolve (Cargo.lock, 2026-12-06): **tauri 2.13.0**,
  tauri-build 2.8.0, tauri-runtime 2.13.0. `@tauri-apps/cli` 2.13.0
  sebagai devDependency; skrip `npm run tauri:dev` /
  `npm run tauri:build` (catatan: `cargo` harus ada di PATH; di sandbox
  ada di `~/.cargo/bin`, di luar PATH default).
- `scripts/verify-tauri-t1.mjs` — 32 pemeriksaan struktur + konfigurasi
  + "Electron tidak berubah" (`npm run verify:tauri-t1`).

Gates T1 (sandbox, 2026-12-06):
- `npm run verify:tauri-t1` — LULUS 32/32.
- `cargo metadata` — berhasil me-resolve dependency graph (406 paket).
- Regresi Electron: `npm test` 331/331, `npm run build` lulus,
  `npm run verify:phase17` lulus.

**Batasan jujur — `cargo check` Tauri TIDAK berjalan di sandbox:**
build gagal di `gdk-sys` ("The system library `gdk-3.0` ... was not
found", exit 101) karena system deps Linux Tauri belum terpasang, dan
apt tidak bisa memasangnya di sandbox: `apt-get update` menggantung
>7 menit tanpa output (dimatikan), lalu `apt-get install` gagal dengan
"libzstd-dev : Depends: libzstd1 (= 1.5.5+dfsg2-2build1.1) but
1.5.5+dfsg2-2build1.1+hatch2 is to be installed / E: Unable to correct
problems, you have held broken packages" (exit 100) — library sistem
sandbox memakai build `+hatch2` yang tidak cocok dengan pin archive.
Jadi **belum terbukti Tauri bisa di-build/di-jalankan penuh**; itu
pekerjaan fase berikutnya di mesin yang punya system deps (atau setelah
apt sandbox diperbaiki). Catatan: `curl` ke crates.io dijawab 403 oleh
proxy, tapi `cargo` sendiri bisa mencapai registry (metadata + unduhan
crate berhasil).

Prasyarat build:
- Linux: `libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev
  librsvg2-dev patchelf` (Tauri 2.x).
- Windows (langkah user-side, belum diverifikasi): instal Rust via
  rustup + **MSVC Build Tools ("Desktop development with C++")** +
  WebView2 (umumnya sudah ada di Windows 10/11), pastikan `cargo`
  ada di PATH, lalu `npm run tauri:dev` / `npm run tauri:build`.

Kekurangan yang dicatat: `icons/icon.icns` (macOS) belum dibuat —
hanya dibutuhkan untuk DMG macOS; `src-tauri/target/` belum masuk
`.gitignore` (tambahkan saat commit).

```bash
npm run verify:tauri-t1  # struktur + konfigurasi + Electron tak berubah
```

## Migrasi Tauri — T2 (KeyVault + Audit Log + Settings)

**Status: crate core Rust murni selesai — belum ada `#[tauri::command]`
untuk settings/keyvault (wiring IPC ke frontend jadi fase T3).**
Electron tetap tidak berubah dan tetap menjadi aplikasi yang berjalan.

Yang ditambahkan:
- `src-tauri/crates/core/` — package `bountyswarm-core` (edition 2021)
  sebagai workspace member (`src-tauri/Cargo.toml` kini punya
  `[workspace]` + app crate bergantung via path). Core TIDAK bergantung
  pada `tauri` supaya `cargo test` bisa jalan di sandbox (app crate
  tetap butuh gdk-sys). Modul: `keyvault`, `audit`, `settings`,
  `validators`. Dependensi: serde + serde_json, chrono, keyring v3
  (3.6.3), thiserror v2.
- **KeyVault** — port setia `src/security/keyVault.ts`: 5 provider,
  trim + panjang 8–512, fail closed tanpa fallback plaintext.
  **Satu perubahan format:** bukan lagi `safeStorage` + file
  `keys.enc.json`, melainkan crate `keyring` — tiap provider = satu
  entri keychain OS (service `id.mybooam.bountyswarm`, username = nama
  provider). Daftar provider terkonfigurasi dicatat di file metadata
  `<userData>/keys.json` (hanya nama provider, tanpa secret) supaya
  `has`/`list` tetap bekerja tanpa membaca plaintext key. **Catatan
  migrasi: file `keys.enc.json` Electron TIDAK dipakai lagi di Tauri —
  pengguna memasukkan ulang key sekali di Tauri; tidak ada migrasi
  otomatis file lama di T2.** Akses keychain dibungkus trait
  `SecretStore` (`KeyringStore` asli, `MemoryStore` untuk test).
- **Audit log** — port setia `src/security/auditLog.ts`: enum 52 event
  (nama persis, `app.start` s.d. `error`), `redact()` rekursif
  (6 kunci, case-insensitive), append JSONL sinkron ke
  `<userData>/logs/audit.log` dengan ts ISO 8601 UTC; gagal tulis
  tidak pernah panic.
- **Settings** — port setia `electron/settingsStore.ts`: struct
  `AppSettings` + `load_settings`/`save_settings` dengan semantik
  toleran yang sama (hilang → default; JSON rusak → error; field tak
  valid → default per-field; migrasi boolean `highContrast`);
  `settings.json` mode 0600 di Unix. Semua validator di-port sebagai
  fungsi pure Rust: `validate_panel_themes`, `validate_accent`
  (termasuk hex kustom + `lighten_hex`), `validate_font_size`,
  `validate_high_contrast`, `is_language` — plus helper `resolve_*`,
  `cycle_panel_theme`, dan palet + rasio WCAG kontras tinggi.
- `scripts/verify-tauri-t2.mjs` — 46 pemeriksaan (struktur, workspace,
  `cargo test`, paritas KeyVault/audit/settings/validator, "Electron
  tidak berubah"). Skrip `verify-tauri-t1` diperbarui: daftar file
  migrasi yang diizinkan kini mencakup `scripts/verify-tauri-t2.mjs`.
- `package.json`: skrip baru `verify:tauri-t2`.

Gates T2 (sandbox, 2026-12-06):
- `cargo test -p bountyswarm-core` — **44 test Rust lulus, 0 gagal**
  (KeyVault 13, audit 9, settings 10, validator 12): validasi key,
  alur save/get/has/list/delete + overwrite, metadata rusak, fail
  closed, redact, format JSONL, roundtrip settings, field tak valid →
  default, migrasi boolean, mode file 0600.
- `npm run verify:tauri-t2` — LULUS 46/46.
- Regresi: `npm test` 331/331, `npm run verify:tauri-t1` 32/32,
  `npm run build` (Electron) lulus.

**Batasan jujur:**
- Keychain OS hidup TIDAK teruji di sandbox (tidak ada Secret Service
  yang jalan): test `KeyringStore` hanya membuktikan `get` untuk entri
  yang tidak ada menghasilkan `Ok(None)` atau error bertipe backend
  (bukan panic). Bukti pertama keychain sungguhan bekerja adalah di
  mesin user (Windows: DPAPI; macOS: Keychain; Linux: Secret Service).
- App crate tetap tidak bisa `cargo check` di sandbox (gdk-sys, batasan
  T1) — karena itu belum ada `#[tauri::command]` di T2; command IPC
  baru ditulis di T3, saat wiring-nya bisa diverifikasi.
- Satu detail API keyring yang sempat salah: `Entry` di keyring 3.x
  tidak punya `delete_password()` — yang benar `delete_credential()`.

```bash
cargo test -p bountyswarm-core   # dari src-tauri/; cargo harus di PATH
npm run verify:tauri-t2          # struktur + cargo test + paritas + git
```

## Migrasi Tauri — T3 (Wiring IPC Settings + KeyVault)

**Status: 5 command Rust + bridge frontend selesai — belum teruji
compile/run (app crate tidak bisa di-`cargo check` di sandbox).
App.tsx BELUM dimigrasi ke bridge (fase frontend tersendiri).**
Electron tetap tidak berubah dan tetap menjadi aplikasi yang berjalan.

Yang ditambahkan:
- `src-tauri/src/commands/` — `mod.rs` (`CommandError` `{code,
  message, params?}` + `AppState` + helper lock), `settings.rs`,
  `keyvault.rs`. Thin wrapper di atas `bountyswarm-core`: tidak ada
  logika validasi/penyimpanan yang diduplikasi. Command:
  `get_settings`, `save_settings`, `save_api_key`, `delete_api_key`,
  `get_api_key_status` — terdaftar di `generate_handler!` di
  `main.rs` (plus `tauri_smoke` tetap ada). `AppState` diinisialisasi
  di `.setup()`: user-data dir dari `app.path().app_data_dir()`,
  settings in-memory (gagal load → default + audit `error`
  `settings.load_failed`, persis startup Electron), bahasa aktif.
- **Urutan validasi dipertahankan persis seperti Electron:** provider
  dulu (`provider.unknown`), baru tipe apiKey (`apikey.notString`).
  Argumen diterima sebagai `serde_json::Value` supaya validasi tipe
  menghasilkan kode itu (bila dideklarasi `String`, Tauri menolak
  argumen non-string sebelum fungsi jalan dan kodenya hilang).
  Audit `key.saved` / `key.save_failed` / `key.deleted` /
  `settings.saved` ditulis seperti Electron.
- **`encryptionAvailable` di Tauri JUJUR (tidak di-hardcode `true`
  seperti Electron):** probe read-only baru di core,
  `encryption_available()` — baca entri keychain yang tidak pernah
  ada (`__bountyswarm_probe__`); backend menjawab → `true`, error →
  `false`. Tidak pernah panic, tidak pernah menulis. Test baru:
  MemoryStore → `true`, FailingStore → `false`, KeyringStore →
  tidak panic.
- **Error:** `CommandError` memakai nama kode katalog Electron yang
  sama (`provider.unknown`, `apikey.notString`,
  `settings.unreadable` + `{detail}`, `settings.invalidJson`).
  Error tanpa kode katalog memakai `keyvault.*` /
  `settings.saveFailed` dengan pesan yang bisa dibaca — bridge
  memakai pesan itu apa adanya (sama seperti error upstream Electron
  yang diteruskan mentah).
- `src/tauri/bridge.ts` — SATU API untuk dua backend: bila
  `window.bountyAPI` ada (Electron) didelegasikan ke sana; bila tidak
  ada (Tauri) memanggil `invoke()` dengan nama command + nama argumen
  yang SAMA PERSIS dengan Rust (`get_settings`, `save_settings`
  `{input}`, `save_api_key` `{provider, api_key}`, `delete_api_key`
  `{provider}`, `get_api_key_status`). Error invoke diterjemahkan
  lewat `errorMessage()` ke bahasa UI aktif (dibaca dari
  `<html lang>`, fallback 'id'); kode tak dikenal → pesan mentah.
  Error yang dilempar membawa `.code` seperti `CodedError`, supaya
  penanganan error UI yang sudah ada (`e.message`) tetap bekerja.
  `@tauri-apps/api` 2.13.0 sebagai dependency runtime (bukan
  devDependency). `tsconfig.json` kini mencakup `src/tauri/**/*`
  supaya bridge ikut di-typecheck `npm run build`.
- `tests/tauri-bridge.test.ts` — 14 test Vitest: jalur Electron
  (delegasi) + jalur Tauri (nama command + argumen invoke persis) +
  terjemahan error berkode katalog vs mentah.
- `scripts/verify-tauri-t3.mjs` — pemeriksaan: command terdaftar,
  thin wrapper core, kecocokan nama command + argumen invoke,
  delegasi Electron, `encryption_available` jujur, cargo test core,
  test bridge, App.tsx + Electron tidak berubah. Skrip
  `verify-tauri-t1`/`verify-tauri-t2` diperbarui: allowlist git kini
  mencakup file T3 + pengecualian `src/tauri/` pada filter
  "tidak ada file src/ yang berubah"; cek `generate_handler!` T1
  dilonggarkan (command bertambah) dan cek "main.rs tetap scaffold
  T1" di T2 diperbarui (tauri_smoke tetap ada).
- `package.json`: dependency `@tauri-apps/api` ^2.13.0 + skrip baru
  `verify:tauri-t3`.

Gates T3 (sandbox, 2026-12-06):
- `cargo test -p bountyswarm-core` — **47 test Rust lulus, 0 gagal**
  (44 T2 + 3 probe `encryption_available` baru).
- `npm test` — Vitest hijau (331 test lama + 14 test bridge baru).
- `npm run verify:tauri-t3` — LULUS semua pemeriksaan.
- Regresi: `npm run verify:tauri-t1` 32/32, `npm run verify:tauri-t2`
  46/46, `npm run build` (Electron) lulus; `rustfmt --check` bersih
  untuk file Rust baru.

**Batasan jujur:**
- Command Rust BELUM teruji compile/run di mana pun: app crate tidak
  bisa `cargo check` di sandbox (gdk-sys, batasan T1). `rustfmt`
  hanya membuktikan sintaksisnya parse. Pembuktian hidup butuh run
  Tauri sungguhan di mesin Bos (Windows: `npm run tauri:dev`).
- App.tsx BELUM memanggil bridge — call-site masih
  `window.bountyAPI` (Electron). Migrasi call-site adalah fase
  frontend tersendiri, supaya verify script Electron yang meng-grep
  App.tsx tidak rusak tanpa manfaat terverifikasi.
- Probe `encryption_available` bersifat read-only, tapi di macOS /
  Linux yang keychain-nya terkunci bisa saja memicu dialog otorisasi
  sistem saat pertama dipakai — belum teruji di mesin nyata.

```bash
cargo test -p bountyswarm-core   # dari src-tauri/; cargo harus di PATH
npm run verify:tauri-t3          # command + bridge + paritas + git
```

## Migrasi Tauri — T4 (LLM Providers + Crew)

**Status: provider LLM + Planner/Analyst/Reporter selesai di
`bountyswarm-core` — teruji via stub HTTP lokal, BUKAN API sungguhan.
Executor TIDAK di-port di T4 (T5: tool runners).** Electron tetap
tidak berubah dan tetap menjadi aplikasi yang berjalan.

Yang ditambahkan:
- `src-tauri/crates/core/src/llm/` — `mod.rs` (ProviderId,
  `LlmError` dengan pesan sama persis dengan TS, trait `LlmProvider`
  + `LlmGenerate`, `route_generate`, `generate_text`),
  `http.rs` (`post_json` cloud: timeout 90 dtk, 429 → rate limit,
  401/403 → key ditolak, detail dipotong 200 karakter),
  `ollama.rs` (base `127.0.0.1:11434`, model default `llama3.1:8b`,
  POST `/api/generate` stream:false, timeout 180 dtk,
  `check_ollama_status` via GET `/api/tags` timeout 5 dtk),
  `gemini.rs` (`gemini-2.5-flash`, header `x-goog-api-key` — bukan
  query string), `deepseek.rs` (`deepseek-chat`, Bearer),
  `claude.rs` (`claude-sonnet-4-5`, `x-api-key` +
  `anthropic-version: 2023-06-01`), `agent_models.rs`
  (`priority_for`: lewati entri bukan-LLM, Ollama selalu terakhir).
  HTTP client: **ureq 3.6.0** (sinkron, TLS rustls pure-Rust —
  `Cargo.lock` terverifikasi tanpa openssl/native-tls). Tanpa key →
  `NotConfigured` (router lanjut ke cadangan); model eksplisit hanya
  untuk Ollama.
- `src-tauri/crates/core/src/agents/` — `mod.rs` (tipe Plan/PlanStep,
  Finding 6 field wajib, Severity/Confidence, ToolResultInput +
  OpenPort/NucleiFinding/SqlmapFinding sebagai data serde saja),
  `team.rs` (TEAM 4 agen disalin VERBATIM + `plan_from_command`
  deterministik), `crew.rs` (prompt builder + parser + fallback
  lokal Planner/Analyst/Reporter: `parse_plan_json` memaksa
  `requiresApproval: true` untuk tool, maks 8 step; PORT_RULES
  9 port verbatim; `analyze_locally`; `build_report_locally`
  struktur Markdown persis termasuk quirk top severity =
  pertama setelah sort leksikografis).
- `src/validate.rs` — `is_allowed_target` (port verbatim,
  termasuk quirk `172.16.` hanya prefix itu).
- `src/test_support.rs` — stub HTTP lokal (TcpListener
  127.0.0.1:0, satu request, menangkap method/path/header/body)
  untuk test provider tanpa jaringan eksternal.
- `scripts/verify-tauri-t4.mjs` — pemeriksaan: model default +
  endpoint + header auth, timeout 90/180/5, router + attempts,
  TEAM verbatim, PORT_RULES 9 port, requiresApproval dipaksa,
  tidak ada kunci hardcode di kode produksi, cargo test ≥ 107,
  tidak ada command Tauri baru, git hanya file T4.
  Skrip `verify-tauri-t1`/`t2`/`t3` diperbarui: allowlist git kini
  mencakup `scripts/verify-tauri-t4.mjs`.
- `package.json`: skrip baru `verify:tauri-t4`.

**Batasan jujur:**
- Provider HANYA teruji via stub HTTP lokal — belum ada satu pun
  panggilan ke API cloud/Ollama sungguhan dari Rust. Bukti pertama
  butuh run Tauri + Ollama di mesin Bos.
- Executor (`runExecutorStep`) + argumen default tool +
  runner tool sungguhan ditunda ke T5. `#[tauri::command]` baru
  tidak ada di T4 (command tetap 5 dari T3).
- Dua detail kecil yang berbeda dari TS (didokumentasikan di kode):
  temperature memakai f64 (f32 membulatkan 0.2); pemotongan string
  dihitung per karakter Unicode (TS per UTF-16 code unit — sama
  untuk teks ASCII biasa).

Gates T4 (sandbox, 2026-12-06):
- `cargo test -p bountyswarm-core` — **138 test Rust lulus, 0 gagal**
  (47 lama + 91 baru T4).
- `npm run verify:tauri-t4` — LULUS semua pemeriksaan.
- Regresi: `npm test` 345/345, `npm run verify:tauri-t1` 32/32,
  `verify:tauri-t2` 46/46, `verify:tauri-t3` 37/37,
  `npm run build` (Electron) lulus; 0 warning Rust.

```bash
cargo test -p bountyswarm-core   # dari src-tauri/; cargo harus di PATH
npm run verify:tauri-t4          # provider + crew + paritas + git
```

## Migrasi Tauri — T5 (Executor + Tool Runners)

**Status: Executor + runner nmap/nuclei/sqlmap selesai di
`bountyswarm-core` — validator/builder/parser persis TS, exec tanpa
shell, approval-first terbukti lewat test. Satu smoke test nmap
SUNGGUHAN lulus di sandbox melawan listener lokal. Nuclei/sqlmap
live TIDAK diuji di sandbox.** Electron tetap tidak berubah dan
tetap menjadi aplikasi yang berjalan.

Yang ditambahkan:
- `src-tauri/crates/core/src/tools/` — `mod.rs` (`ToolError {code,
  params}` membawa kode error persis TS; konstanta timeout
  120/180/300/600 dtk, maxBuffer 8 MB, rawOutput 8000 karakter),
  `nmap.rs` (ports default `1-1024`, maks 2048, regex
  `^\d+(-\d+)?(,\d+(-\d+)?)*$`, builder `-Pn -sT -T4 -p` +
  `-sV`, parser baris `PORT/PROTO STATE SERVICE`),
  `nuclei.rs` (template default `http/technologies`, maks 500
  karakter + larangan `..`, allowlist karakter mencakup path
  absolut Windows `C:\...` + spasi + `(x86)`, severity enum
  dinormalisasi lowercase + koma, builder `-jsonl -silent
  -no-color -duc`, parser JSONL maks 100 temuan),
  `sqlmap.rs` (URL wajib ≥1 param GET `sqlmap.needsParam`,
  builder `--batch --level=1 --risk=1 --threads=1 --timeout=10
  --retries=1 --flush-session`, TANPA `--dump`/`--os-shell`/
  `--sql-shell`, parser blok `Parameter:` + `Type:` + `Title:`
  maks 20 temuan), `exec.rs` (runner proses: `Command` TANPA
  shell, stdin `Stdio::null` — setara /dev/null, WAJIB untuk
  nuclei v3.11.1 — stdout/stderr di-pipe dan dibaca di thread
  terpisah, timeout via polling `try_wait` + `kill`, maxBuffer
  8 MB, exit non-nol + stdout diteruskan, exit non-nol tanpa
  stdout → Failed dengan stderr 300 karakter, ENOENT →
  NotFound, `CREATE_NO_WINDOW` di Windows), `runners.rs`
  (`run_nmap`/`run_nuclei`/`run_sqlmap` sinkron dengan exec yang
  di-inject; resolusi biner via env `NMAP_BINARY`/
  `NUCLEI_BINARY`/`SQLMAP_BINARY` atau nama di PATH;
  `resolve_template_arg` prioritas resmi > bawaan >
  passthrough; `count_templates`/`get_templates_status`/
  `update_official_templates` (600 dtk, output 2000 karakter
  terakhir); output-dir sqlmap per-run di tmp dan SELALU
  dihapus — sukses maupun gagal).
- `src-tauri/crates/core/src/agents/executor.rs` —
  `run_executor_step` + trait sinkron `ExecutorDeps`
  (`request_approval` + `call_tool` yang di-inject):
  manual → `skipped` tanpa approval; tool → args default
  (validasi gagal → `failed` + kode, SEBELUM approval);
  ditolak/tanpa token → `denied` + `executor.deniedByBoss`
  dan `call_tool` TIDAK dipanggil; hasil gagal berkode →
  `failed` + kode itu. Error membawa KODE string, bukan pesan
  terjemahan (terjemahan di lapisan command, core tanpa i18n).
  Tool tak dikenal ditolak di deserialisasi enum `ToolName`
  (fail closed) — cabang `executor.toolUnavailable` TS tidak
  diperlukan di Rust.
- `scripts/verify-tauri-t5.mjs` — pemeriksaan: modul
  tools/executor ada, flag allowlist persis nmap/nuclei/sqlmap,
  timeout 120/180/300/600 + maxBuffer 8 MB, stdin null, tanpa
  shell (`sh -c`/`cmd /C`), prioritas resolveTemplateArg,
  approval-first (manual skipped, denied tidak memanggil tool),
  tidak ada command Tauri baru, cargo test ≥ 178 + 0 warning,
  git hanya file T5. Skrip `verify:tauri-t1`/`t2`/`t3`/`t4`
  diperbarui: allowlist git kini mencakup
  `scripts/verify-tauri-t5.mjs`.
- `package.json`: skrip baru `verify:tauri-t5`.

**Batasan jujur:**
- Nuclei dan sqlmap live TIDAK diuji di sandbox (hanya stub
  exec + parser) — nuclei/sqlmap sungguhan lambat/flaky di
  sandbox; bukti live tetap di mesin Bos (Windows).
- Server MCP sungguhan (`run_nmap`/`run_nuclei`/`run_sqlmap`
  sebagai tool MCP + approval token) BUKAN T5 — itu T6.
  `#[tauri::command]` baru tidak ada di T5 (command tetap 5
  dari T3).
- nmap di sandbox sempat hilang (VM replacement) — diinstal
  ulang dari .deb Ubuntu noble langsung (apt update menggantung
  >3 menit); smoke test memakai nmap 7.94SVN.
- Satu-satunya kode error baru: `tool.outputTooLarge` (TS tidak
  punya kode untuk maxBuffer — di sana pesan plain Error).
  Pemotongan string dihitung per karakter Unicode (TS per
  UTF-16 code unit — sama untuk teks ASCII biasa).

Gates T5 (sandbox, 2026-12-06):
- `cargo test -p bountyswarm-core` — **198 test Rust lulus, 0 gagal,
  0 warning** (138 lama + 60 baru T5: nmap 10, nuclei 11, sqlmap 8,
  exec 8, runners 13 incl. smoke nmap sungguhan, executor 10).
- `npm run verify:tauri-t5` — LULUS 45/45 pemeriksaan.
- Regresi: `npm test` 345/345, `npm run verify:tauri-t1` 32/32,
  `verify:tauri-t2` 46/46, `verify:tauri-t3` 37/37,
  `verify:tauri-t4` lulus, `npm run build` (Electron) lulus.

```bash
cargo test -p bountyswarm-core   # dari src-tauri/; cargo harus di PATH
npm run verify:tauri-t5          # executor + runners + paritas + git
```

## Migrasi Tauri — T6 (MCP Server + Pipeline Full-Scan)

**Status: server MCP JSON-RPC 2.0 sungguhan + pipeline full-scan
selesai di `bountyswarm-core` — server HTTP di 127.0.0.1:0 dengan
Bearer + approvalToken sekali pakai, client MCP, scope minimal,
dan pipeline Executor → Analyst → Reporter dengan semua efek
samping di-inject lewat trait. Server + client diuji melawan
server HTTP SUNGGUHAN di sandbox (401/404/-32700/413, token
sekali pakai lewat HTTP).** Electron tetap tidak berubah dan
tetap menjadi aplikasi yang berjalan.

Yang ditambahkan:
- `src-tauri/crates/core/src/mcp/approvals.rs` —
  `ApprovalStore` + `stable_stringify` persis TS: token 32 byte
  acak hex (crate `rand`), hash SHA-256 dari args yang
  kuncinya diurutkan (crate `sha2`), TTL default 10 menit,
  sekali pakai (`used`), `prune`. Token TIDAK PERNAH ditulis
  ke audit/log.
- `src-tauri/crates/core/src/mcp/server.rs` — server JSON-RPC
  2.0 di atas `tiny_http` (pure Rust, sinkron, tanpa dependensi
  sistem): bind HANYA `127.0.0.1:0`, Bearer wajib (tanpa/salah
  → 401), hanya POST `/mcp` (selain itu 404), method
  `initialize` (protocolVersion `2024-11-05`, serverInfo
  `bountyswarm-mcp` `0.5.0`), `tools/list` (3 tool +
  description + inputSchema verbatim server.ts), `tools/call`
  (tool tak dikenal → -32602; approvalToken hilang/bukan
  string → -32602; argumen tidak valid → -32602 + data
  `{errorCode, params}`; approval gagal → -32602 dan tool
  TIDAK jalan; sukses → result `content:[{type:'text'}]`;
  error tool → result `isError:true` + JSON
  `{error, code, params}`), body bukan JSON → -32700,
  request tanpa jsonrpc 2.0/method → -32600, method tak dikenal
  → -32601, body maks 1 MB. Runner di-inject lewat
  `RunToolFn` (default-nya runner T5 sungguhan); per-request
  thread (tool bisa jalan menit-an); `start/stop` bersih
  (`recv_timeout` 50 ms + join). Server tidak memanggil audit
  sama sekali.
- `src-tauri/crates/core/src/mcp/client.rs` —
  `callMcpTool` + `listMcpTools` via `ureq` (tanpa fitur
  `json` — pola `llm/http.rs` T4, body dikirim sebagai
  string): fetch gagal → `mcp.unreachable`, 401 →
  `mcp.unauthorized`, `data.errorCode` → kode itu diteruskan,
  `content[0].text` bukan string → `mcp.noContent`, JSON
  rusak → `mcp.nonJson`, list gagal → `mcp.listFailed`;
  id request UUID v4; timeout total 660 dtk (lebih panjang
  dari sqlmap 300 dtk).
- `src-tauri/crates/core/src/scope.rs` — port minimal
  `src/scope/scope.ts`: `ProgramScope`/`ScopeFile` +
  `check_scope` (localhost + IP privat SELALU in scope;
  `*.example.com` cocok subdomain termasuk dalam, BUKAN
  apex) + `hostOfTarget` + `validate_scope_file` (kode error
  sama persis). TIDAK ada load/save `scope.json` — pipeline
  menerima daftar programs sebagai parameter; store file jadi
  fase lain.
- `src-tauri/crates/core/src/pipeline.rs` —
  `run_scan_pipeline` + `request_tool_run` + `validate_plan_payload`
  persis `electron/main.ts`: guard single-flight
  (`scan.alreadyRunning`), butuh `mcpUrl` (`mcp.notRunning`),
  per tool step scopeGate DULU (di luar scope → `denied` +
  audit `tool.blocked_out_of_scope` + lanjut, TANPA minta
  persetujuan), `runExecutorStep` + audit hasil yang sama,
  stage events executor→analyst→reporter→done, Analyst
  (`analyst.completed`) → Reporter (`reporter.completed`),
  rekam riwayat BEST-EFFORT (gagal catat → audit
  `scan.record_failed`, scan tetap sukses; record berisi
  id/createdAt/target/program/scheduleId/source/steps/findings
  slim/discarded/reportMarkdown), mode preapproved
  (`PreapprovedRequester`: token diterbitkan langsung dari
  ApprovalStore, audit `approval.granted {preapproved:true}`),
  `validate_plan_payload` (maks 10 step, `requiresApproval`
  dipaksa true, templates nuclei dibersihkan dari `..`),
  `request_tool_run` satu langkah (tool tak dikenal →
  `toolrun.unknownTool`, target invalid, scope ditolak
  SEBELUM approval, single-flight approval
  `approval.pendingExists`). Semua efek samping di-inject:
  `ExecutorDeps` (T5, dipakai ulang), `LlmGenerate` (T4),
  `PipelineEvents`, `ScanRecorder`, `ApprovalRequester`
  (implementasi dialog UI interaktif tinggal di app crate),
  `McpExecutorDeps` (approval via requester + `call_mcp_tool`,
  pemetaan hasil per tool). Error membawa KODE string.
- `scripts/verify-tauri-t6.mjs` — pemeriksaan: modul
  mcp/pipeline/scope ada, ApprovalStore (32 byte, SHA-256,
  sekali pakai, TTL 10 menit), server (bind 127.0.0.1:0,
  Bearer, kode JSON-RPC, 1 MB, approval sebelum tool),
  client (pemetaan error), scope, pipeline (single-flight,
  scopeGate sebelum approval, preapproved, events, recorder
  best-effort, tanpa notifikasi OS), token tidak pernah
  di-log, tidak ada command Tauri baru, cargo test ≥ 248 +
  0 warning, git hanya file T6. Skrip
  `verify:tauri-t1`/`t2`/`t3`/`t4`/`t5` diperbarui: allowlist
  git kini mencakup `scripts/verify-tauri-t6.mjs`.
- `package.json`: skrip baru `verify:tauri-t6`.
- `src-tauri/crates/core/src/tools/mod.rs`: builder
  `ToolError::with_param` (dipakai pipeline untuk param
  tambahan pada error berkode).

**Batasan jujur:**
- Body > 1 MB ditolak dengan **413 + JSON-RPC -32700**
  (bukan koneksi diputus seperti `req.destroy()` di TS):
  `tiny_http` tidak punya API destroy — `Drop` Request malah
  mengirim 500 kosong. Body tetap TIDAK PERNAH di-parse dan
  tool TIDAK PERNAH jalan (dibuktikan test dengan runner
  penghitung); hanya bentuk penolakannya yang berbeda.
- `send_json` ureq butuh fitur `json` yang tidak diaktifkan di
  core — client memakai `.send(body_string)` seperti
  `llm/http.rs` T4 (Content-Type di-set manual).
- Quirk TS dipertahankan: host nuclei/sqlmap yang tidak
  diizinkan di `validate_plan_payload` observable-nya
  `plan.invalidTargetUrl` (bukan `plan.hostNotAllowed`),
  karena `catch` di main.ts mengubahnya.
- Notifikasi OS, file stores (scope/schedules/history),
  command Tauri pipeline, dan dialog persetujuan UI TIDAK
  dikerjakan di T6 — itu fase/app crate berikutnya.
  `#[tauri::command]` baru tidak ada di T6 (command tetap 5
  dari T3). Pipeline belum teruji end-to-end di aplikasi
  (butuh run Tauri + UI).
- `cargo check` app crate tetap tidak berjalan di sandbox
  (gdk-sys) — logika T6 sepenuhnya di `bountyswarm-core`.

Gates T6 (sandbox, 2026-12-06):
- `cargo test -p bountyswarm-core` — **249 test Rust lulus, 0 gagal,
  0 warning** (198 lama + 51 baru T6: approvals 6, client 4,
  server 17 incl. 8 test server HTTP sungguhan di 127.0.0.1:0,
  pipeline 16, scope 8).
- `npm run verify:tauri-t6` — LULUS 59/59 pemeriksaan.
- Regresi: `npm test` 345/345, `npm run verify:tauri-t1` 32/32,
  `verify:tauri-t2` 46/46, `verify:tauri-t3` 37/37,
  `verify:tauri-t4` 59/59, `verify:tauri-t5` 45/45,
  `npm run build` (Electron) lulus.

```bash
cargo test -p bountyswarm-core   # dari src-tauri/; cargo harus di PATH
npm run verify:tauri-t6          # MCP server + pipeline + paritas + git
```

## Keamanan (tidak boleh dilonggarkan)

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
- API key hanya di main process via `safeStorage`; renderer tidak pernah
  melihat key. Jika `safeStorage` tidak tersedia (Linux tanpa keyring),
  penyimpanan GAGAL TERTUTUP — tidak ada fallback plaintext.
- Renderer hanya bisa memanggil `window.bountyAPI` (preload). Semua input
  divalidasi ulang di main process.
- Audit log: setiap perintah Bos, rencana Planner, dan (nanti) persetujuan
  + pemanggilan tool dicatat dengan timestamp.
- Tool ofensif hanya jalan setelah persetujuan eksplisit Bos (Fase 3).
- Audit keamanan kode (Fase A1, 2026-12-07): laporan lengkap di
  `docs/security-audit-2026-12-07.md` — 19 properti PASS, 4 WAIVED
  beralasan, 0 FAIL. Script audit yang bisa dijalankan ulang:
  `npm run security-audit` (`scripts/security-audit.mjs`); ia memeriksa
  properti di atas dari kode setiap kali dijalankan. Temuan terbuka:
  updater Tauri masih placeholder pubkey (fail-closed), keychain live
  belum terbukti, `npm audit` belum bisa jalan di sandbox, tanpa code
  signing, 1 kerentanan dependensi Rust (`lopdf`, lihat laporan).

## Migrasi Tauri — T7 (Stores + Command Pipeline + Migrasi App.tsx)

**Status: stores file + 15 command pipeline + migrasi App.tsx ke
bridge selesai — aplikasi Tauri kini punya seluruh jalur perintah
Bos (execute → approval → full-scan → riwayat + jadwal), dengan
`src/ui/App.tsx` yang sama persis memanggil `bridge.*` sehingga
Electron dan Tauri berbagi satu UI.** Electron tetap tidak berubah
dan tetap menjadi aplikasi yang berjalan; `cargo check` app crate
tetap belum berjalan di sandbox (gdk-sys) — command Rust di bawah
ini diverifikasi STRUKTURAL saja (rustfmt + verify script +
kontrak nama/argumen), BUKAN ter-compile.

Yang ditambahkan:
- `src-tauri/crates/core/src/stores/` (modul baru) — `scope.rs`
  (load/save `scope.json` 0600; hilang → kosong; rusak →
  `scope.unreadable`), `schedules.rs` (port murni
  `src/schedules/schedules.ts`: `validate_schedule` /
  `validate_schedule_list` wrapper `{schedules}`, maks 20,
  `compute_next_run` harian/mingguan via `chrono::Local`,
  `is_schedule_due` / `due_schedules` / `advance_schedule`
  (aturan majukan-nextRunAt-dulu), `build_schedule_steps`
  (nuclei membawa `templates: "http/technologies"`, TANPA field
  args), `upsert_schedule` (pertahankan createdAt+lastRunAt,
  nextRunAt dihitung ulang hanya bila target/jam/frekuensi/hari
  berubah); load/save `schedules.json` 0600 TANPA trailing
  newline — paritas TS), `history.rs` (port
  `electron/scanHistory.ts`: `load_history` / `append_scan` /
  `save_history` / `delete_scan`, `scans.json` 0600, maks 100,
  report dipotong 20.000 karakter, terbaru di depan; tipe
  `ScanRecord` dipakai ulang dari pipeline sehingga file
  Electron lama tetap terbaca; `FileScanRecorder` = implementasi
  nyata trait `ScanRecorder` T6). Plus: `is_valid_command`
  (3–2000 karakter), `OllamaStatus: Serialize`,
  `PipelineRunner::is_running()` untuk ticker.
- `src-tauri/src/commands/approval.rs` (baru) —
  `UiApprovalRequester` (implementasi `ApprovalRequester` T6):
  emit event `bounty:approval-request` (payload sama persis
  dengan `ApprovalRequest` Electron) lalu tunggu jawaban lewat
  channel mpsc, timeout 5 menit (`APPROVAL_TIMEOUT`) → ditolak +
  audit `ApprovalDenied`; single-flight defensif (pending sudah
  ada → `ApprovalOutcome::denied`, tanpa menimpa dialog); token
  diterbitkan dari `ApprovalStore` yang sama dengan server MCP,
  terikat target ternormalisasi validator. `TauriEvents` (emit
  `bounty:pipeline-stage` + `bounty:agent-status`) dan `AgentLlm`
  (port `llmFor`: prioritas per agen, kunci dari KeyVault).
- `src-tauri/src/commands/pipeline_cmds.rs` (baru) — 7 command:
  `execute_command` (Planner core + audit `BossCommand` /
  `PlannerPlanCreated`; TANPA field `note` — bridge yang
  menerjemahkan note), `run_full_scan` (`validate_plan_payload`
  + `ApprovalMode::Interactive` + `spawn_blocking`),
  `request_tool_run`, `get_agent_status`, `resolve_approval`
  (requestId tidak cocok → `approval.notFound`, pending
  dipulihkan), `submit_report` (simulasi — audit
  `ReportSubmitted {simulated: true}`, panjang 50–100.000),
  `get_ollama_status` (`check_ollama_status` T4).
- `src-tauri/src/commands/stores_cmds.rs` (baru) — 8 command:
  `get_scope` / `save_scope`, `get_schedules` /
  `save_schedule` (via `upsert_schedule` core) /
  `delete_schedule` / `run_schedule_now` (pipeline preapproved
  lalu majukan nextRunAt), `get_scan_history` / `delete_scan`,
  plus `check_due_schedules` (ticker: kosong bila MCP belum
  jalan / pipeline berjalan → `schedule.skipped`; majukan
  nextRunAt DULU baru run; audit `schedule.ran` /
  `schedule.run_failed`).
- `src-tauri/src/main.rs` — `.setup()` kini membuat
  `Arc<AppState>` (scope/schedules/settings dimuat dari disk,
  gagal → default + audit), memulai server MCP
  (`start_mcp_server`, 127.0.0.1:0, Bearer acak per-launch di
  memori), self-check `list_mcp_tools`, dan thread ticker
  (tick pertama 30 dtk setelah start, lalu tiap 60 dtk).
  `generate_handler!` kini 21 command (5 T3 + 15 T7 +
  `tauri_smoke`). `AppState` diperluas: `mcp_url` +
  `mcp_bearer_token` + `approval_store` (dipakai BERSAMA server
  MCP) + `pipeline_runner` + `schedules`/`scope` di memori +
  `agent_status` + `pending_approval` single-flight +
  `mcp_server`. `Cargo.toml` app crate: `rand = "0.9"` untuk
  token Bearer per-launch.
- `src/tauri/bridge.ts` diperluas — semua fungsi bagian B +
  event subscribe `onApprovalRequest` / `onPipelineStage` /
  `onAgentStatus` via `listen()` dari `@tauri-apps/api/event`
  (payload SAMA seperti Electron); `executeCommand` menghitung
  `note` dari `source`/`fallbackReason` (kunci
  `main.planNoteLlm` / `main.planNoteFallback`); HackerOne
  disusun dari command KeyVault T3 (JSON `{"username","token"}`
  di provider `hackerone`, TANPA command Rust baru — di mode
  Tauri `getHackerOneStatus` mengembalikan `username: null`).
- `src/ui/App.tsx` — SELURUH 66 call-site `window.bountyAPI.*`
  kini `bridge.*` (import namespace — handler lokal bernama
  sama, mis. `saveSchedule`, jadi bukan named import). TIDAK ADA
  lagi `window.bountyAPI.` di App.tsx; semua `tr()`/heading/
  `data-theme` panel dipertahankan. `src/i18n/strings.ts` +1
  kunci: `bridge.tauriNotAvailable` (ID+EN).
- Operasi yang DITUNDA ke T8 (stub bridge: mode Tauri melempar
  error berkode `tauri.notAvailable`, mode Electron tetap
  mendelegasikan): ekspor/impor scope, status + update template
  Nuclei, `submitReportHackerOne`, `pickAttachments`, ekspor CSV
  riwayat, ekspor/impor backup, ekspor/impor tema, ekspor
  laporan (md/pdf), `getHackerOneReports` /
  `importHackerOneReports` / `openHackerOneReport`, dan seluruh
  update otomatis (`getUpdateState` / `checkForUpdates` /
  `downloadUpdate` / `installUpdate` / `onUpdateStatus` —
  pengecualian: `onUpdateStatus` di Tauri mengembalikan
  unsubscribe no-op, bukan throw, supaya `useEffect` App.tsx
  tidak rusak). Notifikasi OS juga ditunda (butuh plugin).
  Alasan: semuanya butuh dialog file sistem / plugin / API
  HackerOne / updater yang belum bisa diverifikasi di sandbox.
- Verifikasi: `cargo test -p bountyswarm-core` **280/280**
  (249 lama + 31 baru T7: scope 7, schedules 13, history 9,
  validate 1, pipeline `is_running` 1), 0 warning;
  `tests/tauri-bridge.test.ts` **35 test** (14 lama + 21 baru
  T7: kontrak invoke, delegasi Electron, stub tunda,
  `listen()`, komposisi H1, terjemahan note);
  `scripts/verify-tauri-t7.mjs` **96/96** (stores, tabel
  kontrak 15 command + 11 nama argumen, AppState, alur
  approval, ticker, main.rs, bridge + App.tsx, rustfmt bersih
  9 file Rust); Vitest **366/366**; build Electron lulus;
  smoke Electron via xvfb lulus (`app.start` baru +
  `mcpToolsVerified` 3 tool); verify fase 10–30 + t1–t6
  LULUS (t1–t6 diperbarui mengikuti preseden: allowlist git +
  cek `main.rs`/`bridge` yang memang diubah T7).
- Batasan jujur: command Rust T7 BELUM ter-compile di mana pun
  (app crate tidak bisa `cargo check` di sandbox — gdk-sys;
  prasyarat Windows belum terverifikasi); pipeline Tauri belum
  teruji end-to-end di aplikasi (butuh run Tauri + UI di
  Windows); keychain OS hidup belum teruji; satu flake
  `cargo test` di verify-tauri-t6/t7 (lock direktori target
  sesaat — lolos saat di-run ulang, sama seperti T6).

## Migrasi Tauri — T8 (Plugin + Dialog File + HackerOne + Update + Notifikasi OS)

**Status: 21 operasi yang ditunda T7 kini punya command Rust +
bridge nyata — tidak ada lagi stub `tauri.notAvailable` di
bridge.** Electron tetap tidak berubah dan tetap menjadi aplikasi
yang berjalan; `cargo check` app crate tetap belum berjalan di
sandbox (gdk-sys) — command Rust di bawah ini diverifikasi
STRUKTURAL saja (rustfmt + verify script + kontrak nama/argumen),
BUKAN ter-compile.

Yang ditambahkan:
- Plugin (bagian A) — `tauri-plugin-dialog` 2.9.0,
  `tauri-plugin-notification` 2.8.1, `tauri-plugin-opener`
  2.7.3, `tauri-plugin-updater` 2.14.1 (ter-resolve via `cargo
  metadata` terhadap tauri 2.13.0; alasan versi: rilis 2.x
  terbaru yang kompatibel — tidak ada pin eksplisit karena
  `cargo metadata` memilih yang terbaru dalam rentang `^2`).
  Registrasi `.plugin(...)` di `main.rs` (updater memakai
  `Builder::new().build()`, tiga lainnya `init()`).
  `src-tauri/capabilities/default.json` berisi keempat izin
  `default` SAJA (`dialog:default`, `notification:default`,
  `updater:default`, `opener:default`) — tanpa `*`. Catatan:
  `opener:default` bawaan plugin juga mencakup
  `allow-reveal-item-in-dir` + `allow-default-urls`
  (mailto/tel/http/https) — itu isi set `default` plugin
  sendiri, bukan izin tambahan yang kami minta; dari Rust kami
  hanya memanggil `open_url` untuk URL laporan HackerOne yang
  sudah lolos allowlist.
- `src-tauri/src/commands/files_cmds.rs` (baru, 11 command) —
  `export_scope` / `import_scope`, `export_history_csv`
  (filter `scan_ids`), `export_backup` / `import_backup`,
  `export_theme` / `import_theme`, `export_report` (md: tulis
  markdown + newline; pdf: `render_report_pdf` core),
  `pick_attachments`, `export_audit_log` /
  `get_audit_log_info`. Dialog via `DialogExt`
  (`blocking_save_file` / `blocking_pick_file` /
  `blocking_pick_files` — API diverifikasi dari sumber plugin
  2.9.0 yang ter-resolve); judul + defaultPath + filter SAMA
  seperti Electron; batal → `{ok: false, cancelled: true}`.
  Semua command dialog berjalan di `spawn_blocking`. Impor
  backup: validasi dulu (semua-atau-tidak-sama-sekali), lalu
  tulis scope/scans/schedules/settings + append audit (dedupe)
  + perbarui AppState in-memory (scope, schedules, settings,
  language) — persis `main.ts` 1060. Impor tema: validasi dulu,
  lalu `save_settings` dengan field tema + kembalikan settings
  baru. Impor backup/tema mengembalikan `errors` berisi KODE —
  bridge menerjemahkannya via `errorMessage()` ke bahasa UI
  aktif. Judul dialog + alasan skip lampiran + teks notifikasi
  disalin ke Rust di `commands/texts.rs` (id/en, dari
  `strings.ts`) karena command Rust tidak bisa memakai `t()`.
- `src-tauri/src/commands/templates_cmds.rs` (baru, 2 command)
  — `get_nuclei_templates_status` /
  `update_nuclei_templates` (runner core T5 + `SystemExec`,
  single-flight `templates_updating` → `templates.updateInProgress`,
  audit `templates.updated` / `templates.update_failed`).
- `src-tauri/src/commands/hackerone_cmds.rs` (baru, 4 command)
  — `submit_report_hackerone` (kredensial dari KeyVault
  provider 'hackerone' + `parse_hackerone_credentials`;
  severity default 'medium'; lampiran dibaca dari path, batas
  5 × 10 MB; audit `report.submitted` /
  `attachments_skipped` / `attachments_uploaded`),
  `get_hackerone_reports` / `import_hackerone_reports`
  (`list_my_reports` + simpan + audit `hackerone.imported` /
  `import_failed`), `open_hackerone_report` (allowlist regex
  PERSIS `^https://hackerone\.com/reports/\d+$` diperiksa di
  Rust SEBELUM `OpenerExt::open_url`; tidak cocok →
  `h1.invalidReportUrl`). Semua HTTP core memakai `base_url`
  kosong (= default api.hackerone.com); app crate TIDAK PERNAH
  memanggil host itu dari test.
- `src-tauri/src/commands/update_cmds.rs` (baru, 4 command +
  `UpdateState`) — `get_update_state` / `check_for_updates` /
  `download_update` / `install_update` + emit event
  `bounty:update-status` setiap status berubah. Boss-first:
  tidak auto-download, tidak auto-install; guard
  `update.nothingToDownload` / `update.nothingDownloaded`;
  install → audit `update.installed` lalu `Update::install`
  (di Windows keluar dari aplikasi setelah installer jalan, di
  macOS/Linux perlu relaunch). `AppState` diperluas:
  `update_state` + `pending_update` (objek `Update` hasil
  check) + `downloaded_update_bytes` (paket terverifikasi
  tanda tangan).
- `src-tauri/src/commands/notifications.rs` (baru) —
  `notify_scan_completed`: judul/body SAMA seperti Electron
  (kunci `notify.scanTitle` / `notify.scheduledTitle` +
  `scanBody` + `scanBodyTop`, termasuk prefix jadwal),
  ditampilkan hanya bila `settings.notificationsEnabled`;
  dipanggil SETELAH pipeline sukses dari `run_full_scan`
  (interaktif), `run_schedule_now`, dan ticker
  `check_due_schedules` (keduanya terjadwal + nama jadwal).
  Klik notifikasi → fokus jendela utama via
  `Notification::on_action` (didaftarkan sekali di `.setup()`
  `main.rs`; plugin 2.8.1 memang mendukungnya). Gagal tampil
  bersifat best-effort (scan tetap berhasil).
- `src/tauri/bridge.ts` — ke-21 fungsi kini invoke nyata
  (nama command + argumen snake_case mengikuti kontrak T7);
  `onUpdateStatus` → `listen('bounty:update-status')`;
  `tauriNotAvailable` DIHAPUS (tidak ada lagi pemakai).
  `src/ui/App.tsx` TIDAK berubah. Kunci strings
  `bridge.tauriNotAvailable` tetap ada di `strings.ts`
  (tidak dipakai lagi — dibiarkan supaya katalog tidak berubah).
- `tauri.conf.json` — konfigurasi updater: endpoints
  `https://github.com/mybooam/bountyswarm/releases/latest/download/latest.json`
  + `pubkey` placeholder `TODO-GENERATE-MINISIGN-PUBKEY-DAN-ISI-DI-SINI`
  (field `pubkey` WAJIB ada — deserialisasi config plugin
  gagal bila hilang — jadi placeholder string dipakai sampai
  kunci asli dibuat; lihat langkah user-side di bawah).
- Verifikasi: `cargo test -p bountyswarm-core` **337/337**
  (280 lama + 57 baru core T8: backup 14, theme_file 7,
  audit_export 6, csv_export 6, hackerone 18, pdf 6), 0
  warning; `tests/tauri-bridge.test.ts` **16 test baru T8**
  (kontrak 21 invoke, delegasi Electron, terjemahan kode error
  impor, `listen` update-status) + 2 test T7 diperbarui ke
  perilaku baru; Vitest **382/382**; `scripts/verify-tauri-t8.mjs`
  (plugin + capabilities + 21 kontrak command + argumen +
  H1/update/notifikasi + 0 stub + cargo test + rustfmt + git);
  verify fase 10–30 + t1–t7 LULUS (t1–t7 diperbarui mengikuti
  preseden: allowlist git + verify-tauri-t8.mjs; cek stub tunda
  di t7 diganti cek invoke T8); `npm run build` lulus; smoke
  Electron via xvfb lulus (`app.start` baru).
- **Langkah user-side untuk updater (WAJIB sebelum update live
  bisa bekerja):** (1) generate signing key: `npx @tauri-apps/cli
  signer generate -w ~/.tauri/bountyswarm.key` (simpan file
  `.key` + password-nya di tempat aman — JANGAN commit);
  (2) isi `pubkey` di `tauri.conf.json` dengan isi file
  `.key.pub` hasil generate (ganti placeholder TODO); (3) di
  pipeline rilis, sertakan file updater JSON di SETIAP release
  GitHub dengan nama `latest.json` (format Tauri v2:
  `{version, notes, pub_date, platforms: {"windows-x86_64":
  {signature, url}, "darwin-aarch64": {...},
  "linux-x86_64": {...}}}` — `signature` = tanda tangan
  minisign atas artifact, dibuat saat build dengan `--target`
  + signer; paling mudah memakai `tauri-action` yang
  menghasilkan `latest.json` otomatis); (4) build rilis dengan
  `tauri build` (bukan Electron) supaya artifact
  bertanda tangan. Sampai keempat langkah ini selesai, cek
  update live TIDAK AKAN bekerja (endpoint 404 / tanda tangan
  tidak cocok → status 'error') — dan itu perilaku yang benar,
  bukan bug.
- Batasan jujur: command Rust T8 BELUM ter-compile di mana pun
  (app crate tidak bisa `cargo check` di sandbox — gdk-sys;
  prasyarat Windows belum terverifikasi); update live TIDAK
  teruji (butuh langkah user-side di atas + rilis bertanda
  tangan); PDF core BUKAN setara printToPDF Chromium
  (printpdf 0.8.2: A4, font WinAnsi, bold/italic/code-inline
  jadi teks polos, link jadi `teks (url)`, karakter non-Latin-1
  disanitasi — lihat `pdf.rs`); H1 live belum teruji (butuh
  kredensial asli di mesin Bos); kode error baru
  `report.pdfFailed` belum ada di katalog `errors.ts`
  (bridge memakai `message` mentah bila kodenya tidak dikenal);
  dialog file + notifikasi + opener belum teruji di Windows
  (butuh run Tauri sungguhan).

## Menjalankan

```bash
cd bountyswarm
npm install
npm run dev        # Vite (renderer :5173) + tsc watch + Electron
npm run build      # tsc (main) + vite build (renderer)
npm test           # Vitest — router, planner, validasi
npm run typecheck
```

Catatan Linux: `safeStorage` butuh secret service (mis. `gnome-keyring`).
Tanpa itu, tombol Simpan API key akan menampilkan error — itu perilaku
yang benar, bukan bug. Jalankan `gnome-keyring-daemon --start` dulu.

## Roadmap

1. **Fase 1 (ini):** Electron + safeStorage + UI dasar ✅
2. **Fase 2:** CrewAI/LangGraph + Planner + 1 model (Gemini free / Ollama) ✅ — Ollama lokal, crew native TS (lihat § Fase 2)
3. **Fase 3:** MCP server (127.0.0.1 + Bearer) + `run_nmap` + persetujuan Bos ✅ — server JSON-RPC native, approvalToken sekali pakai, nmap sungguhan terverifikasi (lihat § Fase 3)
4. **Fase 4:** Executor, Analyst, Reporter + Router LLM fallback penuh ✅ — pipeline end-to-end terverifikasi (lihat § Fase 4)
5. **Fase 5:** Nuclei, SQLMap, HackerOne, penyempurnaan UI ✅ — semua tool + pengiriman terverifikasi (lihat § Fase 5)
6. **Fase 6:** Scope program + template Nuclei bawaan ✅ — gerbang scope + 3 template terverifikasi (lihat § Fase 6)
7. **Fase 7:** Template Nuclei resmi + ekspor/impor scope ✅ — 14.655 template resmi + roundtrip scope terverifikasi (lihat § Fase 7)
8. **Fase 8:** Lampiran HackerOne + riwayat scan ✅ — alur intent + attachment_ids + perbandingan scan terverifikasi (lihat § Fase 8)
9. **Fase 9:** Notifikasi scan selesai + ekspor laporan ✅ — notifikasi OS + ekspor md/pdf terverifikasi (lihat § Fase 9)
10. **Fase 10:** Mode gelap + statistik temuan ✅ — tema Sistem/Gelap/Terang + kartu statistik terverifikasi (lihat § Fase 10)
11. **Fase 11:** Jadwal scan berkala ✅ — jadwal harian/mingguan + token pre-approved + tick 60 detik terverifikasi (lihat § Fase 11)
12. **Fase 12:** Ringkasan mingguan ✅ — 7 hari vs 7 hari sebelumnya + ekspor Markdown terverifikasi (lihat § Fase 12)
13. **Fase 13:** Pintasan keyboard ✅ — 5 pintasan + overlay bantuan terverifikasi (lihat § Fase 13)
14. **Fase 14:** Ekspor riwayat ke CSV ✅ — CSV RFC 4180 + IPC ekspor terverifikasi (lihat § Fase 14)
15. **Fase 15:** Pencarian di riwayat ✅ — teks AND + filter severity/program/terjadwal terverifikasi (lihat § Fase 15)
16. **Fase 16:** Mode fokus ✅ — 5 panel sekunder disembunyikan, tersimpan di settings (lihat § Fase 16)
17. **Fase 17:** Paket rilis ✅ — AppImage + .deb Linux terverifikasi; NSIS/DMG terkonfigurasi (lihat § Fase 17)
18. **Fase 18:** Cadangan & pulihkan data ✅ — satu file JSON, validasi semua-atau-tidak-sama-sekali (lihat § Fase 18)
19. **Fase 19:** Detail temuan (modal) ✅ — bukti/reproduksi/rekomendasi + salin (lihat § Fase 19)
20. **Fase 20:** Update otomatis ✅ — electron-updater, kanal GitHub Releases (lihat § Fase 20)
21. **Fase 21:** Ekspor audit log ✅ — JSONL + CSV, log tidak berubah (lihat § Fase 21)
22. **Fase 22:** Impor dari HackerOne ✅ — laporan Bos ditarik read-only, maks 100 terbaru (lihat § Fase 22)
23. **Fase 23:** Mode terang/gelap per-panel ✅ — tombol tema di tiap kartu, tersimpan di pengaturan (lihat § Fase 23)
24. **Fase 24:** Multi-bahasa Indonesia/Inggris ✅ — kamus 433 kunci, switcher ID/EN di header, bahasa tersimpan di pengaturan + cadangan (lihat § Fase 24)
25. **Fase 25:** Pesan error main process bilingual ✅ — katalog 177 kode ID/EN, wrapper IPC menerjemahkan CodedError ke bahasa aktif, jembatan kode lewat MCP (lihat § Fase 25)
26. **Fase 26:** Tema kustom (warna aksen) ✅ — 6 preset + color-picker kustom, tersimpan di pengaturan + cadangan (lihat § Fase 26)
27. **Fase 27:** Ekspor/impor tema ✅ — satu file JSON tampilan saja (tema + aksen + tema per-panel), impor atomic tanpa restart (lihat § Fase 27)
28. **Fase 28:** Mode kontras tinggi ✅ — tri-state (Otomatis/Nyala/Mati, mengikuti OS — lihat Fase 30), WCAG AA ≥ 4.5:1 di varian terang+gelap, ikut file tema (lihat § Fase 28)
29. **Fase 29:** Ukuran font ✅ — 4 preset (14/16/18/20), seluruh huruf ikut skala via rem, ikut settings + backup + file tema (lihat § Fase 29)
30. **Fase 30:** Deteksi prefers-contrast OS ✅ — kontras tinggi tri-state (Otomatis/Nyala/Mati), mengikuti pengaturan kontras OS secara live, status efektif tampil di Pengaturan (lihat § Fase 30)
31. **Migrasi Tauri — T1 scaffold ✅ + T2 KeyVault/audit/settings ✅ + T3 wiring IPC settings/KeyVault ✅ + T4 LLM providers + crew ✅ + T5 Executor + tool runners ✅ + T6 MCP server + pipeline ✅ + T7 stores + command pipeline + migrasi App.tsx ✅** — `src-tauri/` + CLI 2.13.0 + `tauri_smoke`; crate `bountyswarm-core` (337 test Rust lulus) dengan KeyVault via keyring, audit 52 event, settings toleran, 41 command Rust (5 T3 + 15 T7 + 21 T8) + bridge frontend `src/tauri/bridge.ts` (Electron↔Tauri) + App.tsx sepenuhnya di bridge (66 call-site), provider LLM (ureq rustls, tanpa OpenSSL) + Planner/Analyst/Reporter + Executor approval-first + runner nmap/nuclei/sqlmap (smoke nmap sungguhan lulus di sandbox; nuclei/sqlmap live belum diuji) + server MCP JSON-RPC 2.0 sungguhan di 127.0.0.1:0 (Bearer + approvalToken sekali pakai, diuji lewat HTTP sungguhan) + pipeline full-scan Executor→Analyst→Reporter (scopeGate sebelum approval, preapproved, recorder best-effort) + stores scope/schedules/history di core + ticker jadwal 60 dtk + approval interaktif (event + channel mpsc, timeout 5 menit); Electron tetap yang jalan; `cargo check` app crate belum berjalan di sandbox (system deps tidak bisa diinstal via apt) — lihat § Migrasi Tauri — T1/T2/T3/T4/T5/T6/T7. **T8 plugin + dialog file + HackerOne + update + notifikasi OS ✅** — 21 command baru (dialog file 11, template Nuclei 2, HackerOne 4, update 4), 0 stub `tauri.notAvailable` tersisa di bridge, plugin dialog 2.9.0 / notification 2.8.1 / opener 2.7.3 / updater 2.14.1 + capabilities `default` + updater endpoints/pubkey placeholder (langkah user-side: signing key minisign + `latest.json` di release — lihat § T8); update live + H1 live + PDF setara printToPDF belum teruji — lihat § Migrasi Tauri — T8.
