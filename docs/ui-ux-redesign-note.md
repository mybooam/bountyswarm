# Catatan Desain — Redesain UI/UX BountySwarm

**Status:** DRAFT — untuk dibaca dan disetujui user. Ini catatan desain, **bukan kode**. Implementasi adalah fase
terpisah, dikerjakan **setelah uji live Tauri (T9) selesai** dan setelah catatan ini disetujui. Tidak ada fitur
yang dihapus; tidak ada perilaku yang berubah — yang berubah hanya tampilan dan susunan.

**Keputusan arah yang sudah dipilih user (bukan lagi pertanyaan):**
1. **Dominasi hitam, oranye, hijau** — hitam sebagai dasar, oranye sebagai aksen utama, hijau sebagai warna pendukung. (§4)
2. **Motion coding sebagai latar belakang** — animasi bertema kode (hujan kode / baris kode yang bergerak halus ala
   terminal) sebagai lapisan latar. (§6)

## 1. Keadaan saat ini (dibaca dari kode)

`src/ui/App.tsx` (~2037 baris), satu kolom vertikal; `main` grid 2 kolom `1.2fr / 1fr`, `max-width: 1180px`.
Urutan 8 panel: **Dasbor Perintah** (status Ollama, textarea perintah, rencana + langkah, Full Scan) → **Tim +
Inbox** (4 agen; temuan, draf laporan 12 baris, kirim HackerOne, lampiran) → **Riwayat Scan** (cari/filter,
bandingkan 2 scan, ekspor CSV) → **Laporan HackerOne** → **Statistik** → **Ringkasan Mingguan** → **Jadwal
Scan** → **Pengaturan** (lebar penuh: API key, kredensial H1, notifikasi, tampilan, tema file, backup, audit log,
update, template Nuclei, scope). Modal: persetujuan tool, detail temuan, bantuan shortcut. Event masuk via bridge:
`onAgentStatus`, `onApprovalRequest`, `onPipelineStage`, `onUpdateStatus`. Token visual: font `system-ui`;
`h1` 1.75rem, `h2` 1rem (sama dengan body); `.card` latar `--card`, border 1px, radius 12px, padding 18px;
tombol primer isi `--accent` teks putih, radius 8px; `.severity`/`.status` pill outline + teks uppercase. Tema:
light (`--bg #f4f6f8`, aksen `#0b5fff`), dark (`--bg #0b0f14`, aksen `#2f81f7`), HC di `src/ui/highContrast.ts`
(WCAG AA ≥ 4.5). Ukuran font 14/16/18/20 px via root `font-size` (Fase 29). i18n: ~434 kunci ID/EN, semua teks
lewat `tr()` — kecuali satu kebocoran (§2, D11).

## 2. Diagnosis — kenapa tampilannya terasa generik / buatan AI

- **D1 — Satu pola kartu untuk semuanya.** Delapan panel memakai `.card` yang persis sama (`styles.css:33`) dan judul
  `h2` yang sama; Dasbor Perintah — jantung produk — tidak bisa dibedakan dari panel Statistik.
- **D2 — Tipografi tanpa karakter.** `font-family: system-ui` (`styles.css:24`), tanpa font mono untuk data; target,
  port (`443/tcp`), hash, dan ID dirender dengan font yang sama seperti paragraf; `h2` 1rem = ukuran body.
- **D3 — Aksen biru generik + tombol yang semuanya sama.** `--accent #0b5fff` adalah biru default ribuan dashboard;
  tombol "Setujui" pada modal persetujuan tool ofensif terlihat persis sama dengan "Ekspor CSV".
- **D4 — Severity dan status hanya dibedakan warna.** `.severity` / `.status` memakai warna teks + border saja;
  `critical` dan `high` sama-sama merah (`--danger`), dibedakan hanya oleh kata di dalamnya — bagi pengguna buta
  warna, informasinya hilang.
- **D5 — Status langkah mentah, tidak diterjemahkan.** `App.tsx:959`: status `done` / `denied` / `failed` dirender
  bahasa Inggris mentah, sementara `idle` / `waiting-approval` / `running` lewat `tr()`.
- **D6 — Inline style tersebar.** ~15 `style={{...}}` di `App.tsx` (mis. `<select>` di Riwayat, flex header)
  menduplikasi token border/radius secara manual — melewati sistem tema, sehingga tema per-panel (Fase 23) bisa bocor.
- **D7 — Umpan balik tersebar.** Setiap panel punya `<p className="note">` sendiri (`exportMsg`, `schedMsg`, …);
  tidak ada satu sistem feedback yang konsisten; pesan penting tenggelam di bawah konten panelnya.
- **D8 — Copy basi.** Subtitle masih "Fase 24: Multi-bahasa" (`strings.ts:48`) — artefak fase pengembangan, bukan
  identitas produk.
- **D9 — Layout 2 kolom yang kaku.** Grid `1.2fr / 1fr` dengan breakpoint tunggal 820px; di jendela minimum
  1200×800, yang terlihat dulu adalah dua kartu berdampingan, bukan alur kerja (perintah → tim → temuan).
- **D10 — Empty state pasif.** `.empty` hanya teks muted ("Belum ada…") tanpa arahan aksi berikutnya (mis. perintah
  contoh).
- **D11 — Kebocoran i18n.** Tombol "Periksa lagi" di panel Template Nuclei (`App.tsx`, Pengaturan → Template)
  di-hardcode bahasa Indonesia, tidak lewat `tr()`; diperbaiki sekalian saat implementasi (satu kunci baru).

## 3. Arah desain — "Konsol Misi" (Mission Control Console)

Produk ini bukan dashboard admin generik — ini ruang komando tempat Bos memberi perintah dan tim agen
mengeksekusinya. Bahasa visualnya konsol/terminal: gelap, data monospace, warna ditahan, informasi padat, status
selalu terbaca sekilas. Tujuannya: terlihat seperti **alat kerja profesional yang dipakai setiap hari**, bukan
halaman pameran. Prinsip: (a) perintah adalah hero; (b) status selalu terlihat tanpa membuka apa-apa; (c) data
dibaca dengan memindai, bukan membaca paragraf; (d) warna punya arti, tidak dipakai untuk dekorasi; (e) motion
hanya di latar, tidak pernah menggerakkan konten.

## 4. Sistem warna — hitam, oranye, hijau (keputusan user)

**Palet utama:** hitam sebagai dasar, oranye sebagai aksen utama, hijau sebagai warna pendukung. Oranye menjadi
**default aksen baru** menggantikan biru `#0b5fff`.

### 4.1 Token (target — rasio kontras wajib ≥ 4.5:1, diukur saat implementasi dengan `contrastRatio()` dari `src/ui/highContrast.ts`)

**Tema gelap (utama):** `--bg #0a0908` (hitam hangat) · `--card #141210` · `--surface #1d1b18` · `--border #2b2825` ·
`--text #f5f1ea` · `--muted #a39c90` · `--accent #f97316` (oranye) · `--on-accent #1c1005` (**teks gelap di atas
oranye** — putih di atas oranye gagal AA, jadi tombol oranye selalu berteks gelap) · `--green #4ade80` (ok /
terhubung / selesai) · `--danger #ef4444`.
**Tema terang (adaptasi, bukan invert):** kertas hangat `#faf8f4` (bukan putih murni), kartu `#fffdf8`, border
`#e7dfd2`, teks `#1a1512`, muted `#6b6257`, aksen `#ea580c` (oranye lebih gelap supaya AA di atas kertas terang),
`--on-accent #1c1005` tetap, hijau teks `#15803d`. **Blok konsol perintah tetap gelap** (`#0a0908`) di kedua tema
— konsol adalah identitas produk, seperti terminal yang tertanam di atas kertas.
**Kontras tinggi:** HC terang — latar `#ffffff`, teks `#000000`, aksen teks `#7c2d12` (oranye-900), border
`#000000`. HC gelap — latar `#000000`, teks `#ffffff`, aksen `#fb923c` (oranye-400, ~8:1 di atas hitam), hijau
`#4ade80`. Latar animasi **mati** di HC (§6). Palet HC tetap didefinisikan di `highContrast.ts` dan dijaga
paritasnya dengan CSS (verify-phase28).

### 4.2 Konflik aksen oranye vs severity — cara membedakannya

- **Rona:** aksen oranye `#f97316` (rona ~21°) vs amber severity `#eab308` (rona ~45°, kuning) — cukup berbeda bila
  berdampingan.
- **Bentuk (utama):** aksen oranye **hanya** muncul sebagai isi tombol, link, dan garis fokus — **tidak pernah**
  sebagai pill severity. Severity **hanya** muncul sebagai pill berlabel teks (`KRITIS` / `TINGGI` / `SEDANG` /
  `RENDAH` / `INFO`) dengan ikon bentuk: kritis = isi penuh + ▲, tinggi = outline + ●, sedang = outline + ◆,
  rendah = outline + ○, info = outline + –. `critical` dan `high` berbagi keluarga merah karena keduanya
  "bahaya", dibedakan oleh isi (solid vs outline) + ikon + label — bukan oleh rona.
- **Peran:** hijau pendukung (status "terhubung / selesai") tampil sebagai titik status / ceklis / teks, sedangkan
  severity RENDAH tampil sebagai pill outline berlabel — konteks dan bentuknya berbeda, jadi tidak tertukar.
  Aturannya: warna aksen = "bisa diklik / identitas produk"; warna severity = "seberapa bahaya temuan ini".
  Keduanya tidak pernah dipakai untuk peran yang lain.

### 4.3 Default aksen baru vs pemilih aksen Fase 26

Preset `orange` di `accentColors.ts` diperbarui hex-nya menjadi light `#ea580c` / dark `#f97316`, dan
`DEFAULT_ACCENT` berubah dari `blue` menjadi `orange`. Enam preset + warna kustom **tetap berfungsi penuh** —
user tetap bisa ganti aksen kapan saja. **Migrasi aman:** perubahan default hanya berlaku untuk instalasi baru;
pengguna yang sudah memilih aksen (tersimpan di `settings.json`) tidak berubah — `validateAccent`
mempertahankan pilihan mereka. Di HC, aksen kustom tetap dikalahkan HC seperti sekarang (aksesibilitas di atas
pilihan aksen).

## 5. Tipografi (rekomendasi — keputusan ada di §10)

- **UI:** Inter 400/500/600/700 — grotesque netral yang terbaca di ukuran kecil, dengan angka tabular untuk statistik.
- **Data/kode:** JetBrains Mono 400/500/600 — untuk target, port, hash, ID, output tool, dan latar hujan kode (§6).
  Membedakan "data" dari "narasi" adalah perubahan yang paling terasa seperti senior.
- **Wordmark:** "BountySwarm" memakai Inter 700 dengan tracking ketat + satu aksen oranye (mis. titik atau garis
  bawah `//`), bukan logo gambar.
- **Skala:** judul seksi menjadi **label eyebrow** — 11–12px, uppercase, letterspacing, warna muted — bukan lagi `h2`
  16px tebal yang bersaing dengan konten. Judul konten 14–15px semibold. Body 14px (basis rem 16 tetap, sesuai
  Fase 29). Data mono 12.5px.
- **Local-first:** kedua font di-bundle sebagai woff2 (lisensi OFL) lewat `@font-face` di `src/ui/fonts/`, dibundel
  Vite ke `dist-renderer/assets` — **tanpa CDN saat runtime**. Fallback: stack sistem (`Segoe UI` + `Cascadia Code`
  di Windows, `SF Pro` + `SF Mono` di macOS). Perkiraan ukuran bundle: ~100–200 KB untuk subset Latin — dapat
  diterima untuk aplikasi desktop.

## 6. Latar motion coding (keputusan user)

**Konsep:** "hujan kode" — 6–8 kolom vertikal glif monospace yang melayang turun perlahan di belakang konten,
memakai fragmen keluaran tool yang nyata tapi statis (mis. `443/tcp open`, `http/technologies`, `GET /?id=1`,
`nuclei -u …`) — bukan data scan sungguhan dan **tidak pernah** menampilkan rahasia/kunci.
- **Implementasi — CSS dulu.** Satu `<div className="code-rain" aria-hidden="true">` fixed (`position: fixed;
  inset: 0; z-index: 0; pointer-events: none`), anak pertama `.app`; tiap kolom adalah span dengan keyframes
  `translateY` (durasi 45–90 detik, stagger acak, `transform` + `opacity` saja — ramah compositor). Canvas
  **tidak** dipakai di v1: lebih banyak CPU + lebih banyak kode untuk hasil yang sama; hanya opsi cadangan bila CSS
  tidak mencapai nuansa yang diinginkan.
- **Keterbacaan (non-negosiable):** di atas hujan ada lapisan **scrim** — gradasi memakai `--bg` pada opasitas
  ~92% — sehingga kontras teks tidak berubah oleh animasi. Opasitas glif dibatasi 0.05–0.08 (gelap) / 0.04
  (terang). Rasio kontras teks diukur **dengan scrim terpasang**.
- **Performa:** maks 8 kolom; animasi hanya `transform`/`opacity`; saat dokumen tersembunyi (`visibilitychange` →
  hidden) atau jendela tidak fokus, `animation-play-state: paused`. Tidak ada timer JS yang berjalan terus.
- **Reduced motion — WAJIB dihormati:** `@media (prefers-reduced-motion: reduce)` → hujan `display: none`
  sepenuhnya. **High-contrast → hujan mati** juga (atau diredam sampai praktis tak terlihat) supaya kontras tetap
  lolos AA. Tema terang: glif tinta gelap opasitas 0.04 di atas kertas hangat.
- **Pengaruh ke verify / smoke test:** hampir nol. Perubahan visual saja: struktur DOM yang ada tidak berubah
  (hanya +1 div `aria-hidden`), semua `tr()` / heading / `data-theme` tetap. Smoke test Electron memeriksa audit
  log, bukan piksel — tidak terpengaruh. Pemeriksaan visual dilakukan dengan screenshot (desktop 1920 + 1200×800,
  terang/gelap/HC, ID/EN) di fase implementasi, seperti pola Motion Refresh di website.
- **Opsi tambahan (keputusan di §10):** toggle "Latar animasi" di Pengaturan — butuh satu field settings baru
  (`AppSettings.motionBackground`, default `true`). Bukan keharusan; `prefers-reduced-motion` + HC sudah menutup
  kebutuhan aksesibilitas.

## 7. Arsitektur informasi baru

Layout satu kolom dengan zona berurutan menurut alur kerja — bukan grid 2 kolom yang menumpuk kartu secara acak:
1. **Header ringkas:** wordmark + status Ollama (titik hijau/merah + teks, bukan paragraf kecil) + ID/EN + fokus +
   pintasan + badge Lokal.
2. **Zona 1 — Konsol Perintah (hero, lebar penuh, selalu gelap).** Textarea perintah bergaya terminal (prompt `>` +
   mono), tombol kirim oranye, status Ollama di dalam konsol, rencana + langkah sebagai baris terminal di bawahnya.
   Inilah yang dilihat pertama kali di 1200×800 — tanpa scroll.
3. **Zona 2 — Strip Tim (satu baris, bukan kartu).** 4 agen sebagai chip status live (titik + nama + status) + baris
   stage pipeline saat scan berjalan. Menggantikan daftar `.agents` yang sekarang memakan satu kartu penuh.
4. **Zona 3 — Temuan (tabel data padat, lebar penuh).** Menggantikan daftar `.findings`: kolom Severity | Judul |
   Confidence | Target | Aksi ("Lihat"). Urut default severity tertinggi dulu. Baris bisa diklik → modal detail.
   Kepadatan tabel adalah keputusan terbuka (§10, Q3).
5. **Zona 4 — Grid sekunder 2 kolom:** Riwayat | Statistik; Ringkasan | Jadwal; HackerOne — isi dan urutan relatif
   sama seperti sekarang, hanya perlakuan visualnya berubah.
6. **Zona 5 — Pengaturan (lebar penuh, paling bawah)** dengan sub-bagian berlabel eyebrow (API Key, HackerOne,
   Notifikasi, Tampilan, Cadangan, Audit, Pembaruan, Template, Scope) — bukan lagi `h2` besar yang berulang.
7. **Focus mode:** hanya Zona 1–3 yang tampil (sekunder disembunyikan, seperti sekarang) — hujan kode tetap, karena
   ia latar, bukan konten.
8. **Jendela minimum 1200×800:** Zona 1 + Zona 2 + kepala tabel temuan harus muat di viewport pertama tanpa scroll.
   `max-width` naik 1180 → 1240px. Breakpoint sempit (< 820px) tetap satu kolom.

## 8. Inventaris komponen — apa berubah, apa tidak

| Komponen | Berubah | Tidak berubah |
|---|---|---|
| Header | wordmark baru, status Ollama jadi titik + teks | tombol bahasa, fokus, pintasan, badge |
| Konsol Perintah | terminal gelap, prompt `>`, mono, tombol oranye; langkah jadi baris terminal dengan titik status + label terjemahan (perbaiki D5) | semua fungsi: kirim perintah, jalankan langkah, Full Scan, stage pipeline |
| Strip Tim | daftar kartu → 4 chip satu baris | status 4 agen + event `onAgentStatus` |
| Tabel Temuan | daftar → tabel, pill severity baru (bentuk + ikon + label) | isi temuan, modal detail, salin temuan |
| Modal Persetujuan | tombol "Setujui" bergaya bahaya (isi merah/amber, bukan aksen) + border amber | isi argumen, guard keyboard, timeout |
| Modal Detail Temuan | strip header severity, tipografi mono untuk bukti | semua seksi, Esc |
| Riwayat / Statistik / Ringkasan / Jadwal | baris lebih padat, tanggal mono, angka tabular, track bar lebih tipis | cari/filter, bandingkan, ekspor, semua perhitungan |
| Pengaturan | sub-bagian berlabel eyebrow, kontrol dikelompokkan | semua kontrol + penyimpanan |
| Banner safety | dari kotak kuning besar → garis status ramping di bawah header | isi peringatan persetujuan + scope |
| Empty state & umpan balik | ikon + teks + aksi berikutnya; satu gaya garis status berikon | pesan tetap inline per panel (bukan toast baru) |
| Help overlay | gaya `kbd` + tipografi baru | semua shortcut + Esc |

## 9. Yang WAJIB dipertahankan (batas-batas)

- **Fase 23 — tema per-panel:** `<section data-theme>` + tombol "Tema: …" di tiap panel tetap ada (boleh dirias
  ulang jadi tombol ghost kecil). Blok konsol perintah memakai token gelap tetap dan **tidak** mengikuti tema panel
  — ini pengecualian yang disengaja, dicatat di implementasi.
- **Fase 26 — warna aksen:** 6 preset + kustom + reset tetap berfungsi; hanya default dan hex preset oranye yang
  berubah (§4.3). Validasi + `resolveAccent` tidak berubah.
- **Fase 28–30 — kontras tinggi + ukuran font + deteksi OS:** palet HC didefinisikan ulang di `highContrast.ts`
  **dan** `styles.css` secara paritas (verify-phase28 memeriksanya); preset font 14/16/18/20 tetap; `auto` tetap
  mengikuti `prefers-contrast` OS secara live.
- **Bilingual ID/EN:** semua teks tetap lewat `tr()`; kunci baru (label eyebrow, empty state, toggle latar)
  ditambahkan ke kamus ID **dan** EN (paritas diperiksa verify-phase24). D11 diperbaiki sekalian.
- **Aksesibilitas:** kontras AA (≥ 4.5:1) untuk semua pasangan teks/latar termasuk pill severity dan teks di atas
  oranye; shortcut keyboard Fase 13 tetap; urutan Esc (detail → help → focus → approval guard) tetap;
  `:focus-visible` tetap jelas; `prefers-reduced-motion` dihormati (§6).
- **Satu UI untuk dua backend:** redesign tidak boleh mengikat ke Electron atau Tauri — semua pemanggilan tetap
  lewat `bridge.ts`. Tidak ada kode khusus backend di UI.
- **Verify script:** fase 10–30 + tauri t1–t8 melakukan grep struktural pada `App.tsx` (`tr('…')`, heading,
  `data-theme`). Redesign mempertahankan pola itu; bila satu pola harus berubah (mis. `h2` → label eyebrow),
  script yang bersangkutan diperbarui di fase implementasi — dicatat sebagai pekerjaan, bukan alasan menolak
  perubahan.

## 10. Keputusan terbuka untuk user

1. **Font — Q1.** Rekomendasi: Inter + JetBrains Mono (dibundel, §5). Alternatif: (a) Space Grotesk (display) +
   IBM Plex Mono, (b) font sistem saja tanpa bundel (`Segoe UI` + `Cascadia Code` di Windows). Pilih yang mana?
2. **Dark-first sebagai default instalasi baru — Q2.** Mengikuti dominasi hitam, rekomendasi: default tema baru =
   `dark` (bukan `system`); pengguna lama tidak berubah. Setuju?
3. **Kepadatan tabel temuan — Q3.** Nyaman (baris ~52px) atau padat (~40px, lebih banyak temuan terlihat
   sekaligus)? Default rekomendasi: nyaman.
4. **Latar motion coding — Q4.** Isi hujan: fragmen keluaran tool (rekomendasi) vs glif abstrak vs satu baris yang
   mengetik? Dan apakah perlu toggle "Latar animasi" di Pengaturan, atau cukup `prefers-reduced-motion` + HC?
5. **Cakupan fase implementasi — Q5.** Sekaligus (S0–S4 dalam satu fase) atau bertahap (S0–S1 dulu, S2–S4 menyusul
   setelah dicek)?
6. **Yang tidak boleh disentuh — Q6.** Adakah bagian UI yang harus dipertahankan apa adanya (mis. tema terang saat
   ini untuk pengguna yang menyukainya)?

## 11. Risiko + tahapan implementasi (untuk fase kode nanti)

**Risiko utama:** `App.tsx` 2037 baris dalam satu file — refactor visual di file sebesar itu rawan merusak logika.
Mitigasi: jangan ubah logika dan state di tahap visual; komponen baru yang kecil (`SeverityPill`, `StatusDot`,
`CodeRain`) dibuat sebagai file terpisah di `src/ui/components/`; `App.tsx` hanya memakainya. Risiko lain:
paritas HC (`highContrast.ts` ↔ CSS) pecah — verify-phase28 menjaganya; dan tema per-panel vs blok konsol gelap (§9).
**Tahapan yang diusulkan (kecil, terverifikasi, satu per satu):**
- **S0 — Token & font.** Token warna baru + `@font-face` + skala tipografi di `styles.css` saja; tanpa perubahan
  JSX. Gate: semua verify script tetap lolos.
- **S1 — Layout.** Header ringkas + Konsol Perintah hero + strip Tim + grid sekunder. Gate: verify script yang grep
  heading diperbarui seperlunya.
- **S2 — Komponen.** Tabel temuan, pill severity/status baru, modal persetujuan bergaya bahaya, empty state, banner
  ramping. Gate: Vitest + verify fase 19 (detail temuan) + fase 3 (approval).
- **S3 — Latar motion coding.** `CodeRain` + scrim + toggle (bila disetujui) + aturan reduced-motion/HC. Gate:
  pemeriksaan visual + `prefers-reduced-motion` diuji di browser.
- **S4 — Polish + verifikasi.** Screenshot desktop 1920 + 1200×800 (terang/gelap/HC, ID/EN), kontras diukur ulang,
  verify fase 10–30 + tauri t1–t8, smoke Electron, build Tauri.

---

*Dasar: `src/ui/App.tsx`, `src/ui/styles.css`, `src/ui/panelThemes.ts`, `src/ui/accentColors.ts`,
`src/ui/highContrast.ts`, `src/ui/fontSize.ts`, `src/i18n/strings.ts` (branch `tauri-migration`, 1b20e55).
Catatan ini bukan kode; implementasi menunggu persetujuan user + selesainya uji live Tauri (T9).*
