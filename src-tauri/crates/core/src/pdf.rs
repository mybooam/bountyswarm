//! Ekspor laporan ke PDF — port `src/reports/markdownToHtml.ts`
//! (bagian markdown + `sanitizeExportFilename`) + pengganti
//! `printToPDF` Electron (dulu via jendela tersembunyi + Chromium).
//!
//! Layout sederhana A4 (210×297 mm, margin 20 mm) memakai crate
//! `printpdf` + font bawaan (Helvetica / Helvetica-Bold / Courier):
//! judul besar + baris meta "Dibuat oleh BountySwarm" + blok
//! markdown (heading 1–3 dengan ukuran berbeda, paragraf dengan
//! word-wrap, list dengan bullet, blok code monospace, garis hr).
//!
//! Batasan fidelity yang didokumentasikan (bukan setara printToPDF
//! Chromium):
//! - Bold/italic/code-inline dirender sebagai teks polos (penanda
//!   `**`, `*`, backtick dihapus); link `[teks](url)` dirender
//!   sebagai `teks (url)`.
//! - Word-wrap memakai estimasi lebar rata-rata karakter (bukan
//!   metrik font eksak), jadi baris bisa sedikit lebih pendek dari
//!   lebar penuh — tidak pernah meluber ke luar margin.
//! - Font bawaan WinAnsi: karakter di luar Latin-1 disanitasi
//!   (mis. '—' → '-', '•' → '-', '→' → '->', sisanya '?').
//! - Tidak ada header/footer nomor halaman, gambar, atau tabel.

use crate::tools::ToolError;
use printpdf::{
    BuiltinFont, Color, Line, LinePoint, Mm, Op, PdfDocument, PdfPage, PdfSaveOptions, Point, Pt,
    Rgb, TextItem,
};

/// Kode error baru core (belum ada di katalog errors.ts — mengikuti
/// preseden `tool.outputTooLarge`): render PDF gagal.
pub const PDF_FAILED_CODE: &str = "report.pdfFailed";

/// Nama file aman dari judul laporan (tanpa karakter terlarang OS)
/// — port persis `sanitizeExportFilename` di markdownToHtml.ts:
/// lowercase, hanya [a-z0-9 + aksen Latin + spasi _ -], spasi/_ →
/// '-', maks 80 karakter, fallback 'laporan-bountyswarm'.
pub fn sanitize_export_filename(title: &str) -> String {
    let lower = title.trim().to_lowercase();
    let mut kept = String::new();
    for c in lower.chars() {
        if c.is_ascii_alphanumeric()
            || ('\u{00c0}'..='\u{024f}').contains(&c)
            || c.is_whitespace()
            || c == '_'
            || c == '-'
        {
            kept.push(c);
        }
    }
    // [\s_]+ → '-'
    let mut collapsed = String::new();
    let mut in_sep = false;
    for c in kept.chars() {
        if c.is_whitespace() || c == '_' {
            if !in_sep {
                collapsed.push('-');
                in_sep = true;
            }
        } else {
            collapsed.push(c);
            in_sep = false;
        }
    }
    // -+ → '-'
    let mut single = String::new();
    let mut prev_dash = false;
    for c in collapsed.chars() {
        if c == '-' {
            if !prev_dash {
                single.push(c);
            }
            prev_dash = true;
        } else {
            single.push(c);
            prev_dash = false;
        }
    }
    // Trim '-' di ujung, lalu potong 80 karakter.
    let trimmed = single.trim_matches('-');
    let sliced: String = trimmed.chars().take(80).collect();
    if sliced.is_empty() {
        "laporan-bountyswarm".to_string()
    } else {
        sliced
    }
}

/// Sanitasi teks untuk font bawaan WinAnsi: karakter Latin-1
/// dipertahankan, beberapa tanda umum dipetakan, sisanya '?'.
fn sanitize_text(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '—' | '–' => '-',
            '‘' | '’' => '\'',
            '“' | '”' => '"',
            '…' => '.',
            '•' => '-',
            '→' => '>',
            '←' => '<',
            '×' => 'x',
            c if (c as u32) <= 0xFF => c,
            _ => '?',
        })
        .collect()
}

/// Hapus penanda inline markdown; link jadi `teks (url)`.
fn strip_inline(text: &str) -> String {
    // Link [teks](url) — hanya http(s) yang membawa URL-nya.
    let mut out = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '[' {
            if let Some(close_bracket) = chars[i + 1..].iter().position(|&c| c == ']') {
                let text_start = i + 1;
                let text_end = i + 1 + close_bracket;
                let after = text_end + 1;
                if after < chars.len() && chars[after] == '(' {
                    if let Some(close_paren) = chars[after + 1..].iter().position(|&c| c == ')') {
                        let url: String =
                            chars[after + 1..after + 1 + close_paren].iter().collect();
                        let label: String = chars[text_start..text_end].iter().collect();
                        if url.starts_with("http://") || url.starts_with("https://") {
                            out.push_str(&format!("{label} ({url})"));
                        } else {
                            out.push_str(&label);
                        }
                        i = after + 1 + close_paren + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    // Penanda bold/italic/code-inline dibuang (render teks polos).
    out.replace("**", "").replace('`', "").replace('*', "")
}

#[derive(Debug)]
enum Block {
    Heading(u8, String),
    Para(String),
    List(String),
    Code(Vec<String>),
    Hr,
}

fn parse_blocks(markdown: &str) -> Vec<Block> {
    let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks = Vec::new();
    let mut in_code = false;
    let mut code_lines: Vec<String> = Vec::new();
    for raw_line in normalized.split('\n') {
        let line = raw_line;
        if line.trim().starts_with("```") {
            if in_code {
                blocks.push(Block::Code(std::mem::take(&mut code_lines)));
                in_code = false;
            } else {
                in_code = true;
            }
            continue;
        }
        if in_code {
            code_lines.push(line.to_string());
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let hashes = trimmed.chars().take_while(|&c| c == '#').count();
        if (1..=3).contains(&hashes) && trimmed.chars().nth(hashes) == Some(' ') {
            blocks.push(Block::Heading(
                hashes as u8,
                strip_inline(trimmed[hashes + 1..].trim()),
            ));
            continue;
        }
        if trimmed.len() >= 3
            && (trimmed.chars().all(|c| c == '-') || trimmed.chars().all(|c| c == '*'))
        {
            blocks.push(Block::Hr);
            continue;
        }
        if let Some(item) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        {
            blocks.push(Block::List(strip_inline(item)));
            continue;
        }
        blocks.push(Block::Para(strip_inline(trimmed)));
    }
    if in_code {
        blocks.push(Block::Code(code_lines));
    }
    blocks
}

/// Estimasi lebar teks (pt) dari jumlah karakter — Helvetica
/// rata-rata ~0,5 em, Courier monospace 0,6 em.
fn est_width_pt(text: &str, font_size: f32, factor: f32) -> f32 {
    text.chars().count() as f32 * font_size * factor
}

/// Bagi teks menjadi baris-baris yang muat dalam `max_width_pt`.
/// Kata yang lebih panjang dari lebar baris dipotong paksa.
fn wrap_text(text: &str, font_size: f32, factor: f32, max_width_pt: f32) -> Vec<String> {
    let max_chars = ((max_width_pt / (font_size * factor)) as usize).max(1);
    let mut lines: Vec<String> = Vec::new();
    for word_chunk in text.split('\n') {
        let mut current = String::new();
        for word in word_chunk.split_whitespace() {
            if word.chars().count() > max_chars {
                // Kata raksasa: potong paksa per max_chars.
                if !current.is_empty() {
                    lines.push(std::mem::take(&mut current));
                }
                let mut rest = word;
                while rest.chars().count() > max_chars {
                    let (head, tail) = split_at_char(rest, max_chars);
                    lines.push(head.to_string());
                    rest = tail;
                }
                current = rest.to_string();
                continue;
            }
            if current.is_empty() {
                current = word.to_string();
            } else if current.chars().count() + 1 + word.chars().count() <= max_chars {
                current.push(' ');
                current.push_str(word);
            } else {
                lines.push(std::mem::take(&mut current));
                current = word.to_string();
            }
        }
        lines.push(current);
    }
    lines
}

fn split_at_char(s: &str, n: usize) -> (&str, &str) {
    match s.char_indices().nth(n) {
        Some((idx, _)) => s.split_at(idx),
        None => (s, ""),
    }
}

const PAGE_W_MM: f32 = 210.0;
const PAGE_H_MM: f32 = 297.0;
const MARGIN_MM: f32 = 20.0;
const CONTENT_W_PT: f32 = (PAGE_W_MM - 2.0 * MARGIN_MM) * 2.834_65;

fn pt_to_mm(pt: f32) -> f32 {
    pt * 0.352_778
}

/// Satu halaman PDF yang sedang dibangun (daftar op).
struct PageBuilder {
    pages: Vec<PdfPage>,
    ops: Vec<Op>,
}

impl PageBuilder {
    fn new() -> Self {
        PageBuilder {
            pages: vec![],
            ops: vec![],
        }
    }

    /// Tutup halaman saat ini dan mulai halaman baru.
    fn new_page(&mut self) {
        let ops = std::mem::take(&mut self.ops);
        self.pages
            .push(PdfPage::new(Mm(PAGE_W_MM), Mm(PAGE_H_MM), ops));
    }

    fn finish(mut self) -> Vec<PdfPage> {
        self.new_page();
        self.pages
    }

    /// Tambah satu baris teks pada posisi (x, y) mm dari bawah.
    fn text(&mut self, text: &str, size: f32, font: BuiltinFont, x_mm: f32, y_mm: f32) {
        let clean = sanitize_text(text);
        if clean.trim().is_empty() {
            return;
        }
        self.ops.push(Op::StartTextSection);
        self.ops.push(Op::SetFontSizeBuiltinFont {
            size: Pt(size),
            font,
        });
        self.ops.push(Op::SetTextCursor {
            pos: Point::new(Mm(x_mm), Mm(y_mm)),
        });
        self.ops.push(Op::WriteTextBuiltinFont {
            items: vec![TextItem::Text(clean)],
            font,
        });
        self.ops.push(Op::EndTextSection);
    }

    /// Garis horizontal dari x1 ke x2 pada ketinggian y (mm).
    fn hline(&mut self, y_mm: f32, thickness_pt: f32, gray: f32) {
        self.ops.push(Op::SetOutlineColor {
            col: Color::Rgb(Rgb::new(gray, gray, gray, None)),
        });
        self.ops.push(Op::SetOutlineThickness {
            pt: Pt(thickness_pt),
        });
        self.ops.push(Op::DrawLine {
            line: Line {
                points: vec![
                    LinePoint {
                        p: Point::new(Mm(MARGIN_MM), Mm(y_mm)),
                        bezier: false,
                    },
                    LinePoint {
                        p: Point::new(Mm(PAGE_W_MM - MARGIN_MM), Mm(y_mm)),
                        bezier: false,
                    },
                ],
                is_closed: false,
            },
        });
    }

    /// Warna isi (fill) untuk teks berikutnya.
    fn set_fill_gray(&mut self, gray: f32) {
        self.ops.push(Op::SetFillColor {
            col: Color::Rgb(Rgb::new(gray, gray, gray, None)),
        });
    }
}

/// Render markdown menjadi PDF (bytes). Judul + meta selalu ada
/// walau markdown kosong.
pub fn render_report_pdf(markdown: &str, title: &str) -> Result<Vec<u8>, ToolError> {
    let title_clean = sanitize_text(title.trim());
    let doc_title = if title_clean.is_empty() {
        "Laporan BountySwarm".to_string()
    } else {
        title_clean.clone()
    };
    let mut builder = PageBuilder::new();
    // y = jarak dari bawah halaman (mm).
    let mut y = PAGE_H_MM - MARGIN_MM;

    // -- Judul + meta -------------------------------------------------
    let title_size = 22.0f32;
    builder.text(
        &title_clean,
        title_size,
        BuiltinFont::HelveticaBold,
        MARGIN_MM,
        y,
    );
    y -= pt_to_mm(title_size * 1.35);
    builder.hline(y + 2.0, 0.8, 0.1);
    y -= 4.0;
    let meta_size = 10.0f32;
    builder.set_fill_gray(0.4);
    builder.text(
        "Dibuat oleh BountySwarm",
        meta_size,
        BuiltinFont::Helvetica,
        MARGIN_MM,
        y,
    );
    builder.set_fill_gray(0.0);
    y -= pt_to_mm(meta_size * 1.35) + 6.0;

    // -- Blok markdown ------------------------------------------------
    // Pastikan ada ruang `need` mm sebelum menggambar; bila tidak,
    // pindah ke halaman baru.
    macro_rules! ensure_space {
        ($need:expr) => {
            if y - $need < MARGIN_MM {
                builder.new_page();
                y = PAGE_H_MM - MARGIN_MM;
            }
        };
    }
    for block in parse_blocks(markdown) {
        match block {
            Block::Heading(level, text) => {
                let size = match level {
                    1 => 17.0,
                    2 => 14.0,
                    _ => 12.0,
                };
                let line_h = pt_to_mm(size * 1.35);
                ensure_space!(line_h + 4.0);
                y -= 4.0;
                let lines = wrap_text(&text, size, 0.52, CONTENT_W_PT);
                for line in lines {
                    ensure_space!(line_h);
                    builder.text(&line, size, BuiltinFont::HelveticaBold, MARGIN_MM, y);
                    y -= line_h;
                }
                y -= 2.0;
            }
            Block::Para(text) => {
                let size = 11.0f32;
                let line_h = pt_to_mm(size * 1.4);
                for line in wrap_text(&text, size, 0.5, CONTENT_W_PT) {
                    ensure_space!(line_h);
                    builder.text(&line, size, BuiltinFont::Helvetica, MARGIN_MM, y);
                    y -= line_h;
                }
                y -= 3.0;
            }
            Block::List(text) => {
                let size = 11.0f32;
                let line_h = pt_to_mm(size * 1.4);
                let wrapped = wrap_text(
                    &text,
                    size,
                    0.5,
                    CONTENT_W_PT - 12.0 - est_width_pt("- ", size, 0.5),
                );
                for (idx, line) in wrapped.iter().enumerate() {
                    ensure_space!(line_h);
                    let prefix = if idx == 0 { "- " } else { "  " };
                    builder.text(
                        &format!("{prefix}{line}"),
                        size,
                        BuiltinFont::Helvetica,
                        MARGIN_MM,
                        y,
                    );
                    y -= line_h;
                }
                y -= 1.0;
            }
            Block::Code(lines) => {
                let size = 9.5f32;
                let line_h = pt_to_mm(size * 1.35);
                for raw in lines {
                    let text = if raw.is_empty() { " ".to_string() } else { raw };
                    for line in wrap_text(&text, size, 0.6, CONTENT_W_PT - 12.0) {
                        ensure_space!(line_h);
                        builder.text(&line, size, BuiltinFont::Courier, MARGIN_MM + 4.0, y);
                        y -= line_h;
                    }
                }
                y -= 3.0;
            }
            Block::Hr => {
                ensure_space!(6.0);
                builder.hline(y, 0.5, 0.8);
                y -= 6.0;
            }
        }
    }

    let mut doc = PdfDocument::new(&doc_title);
    doc.with_pages(builder.finish());
    // optimize: false → stream tidak dikompresi, supaya teks judul
    // tetap bisa ditemukan sebagai byte literal di dalam PDF.
    let opts = PdfSaveOptions {
        optimize: false,
        ..Default::default()
    };
    let mut warnings = vec![];
    let bytes = doc.save(&opts, &mut warnings);
    if bytes.is_empty() {
        return Err(ToolError::new(PDF_FAILED_CODE));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_export_filename_rules() {
        assert_eq!(
            sanitize_export_filename("Laporan XSS di Acme"),
            "laporan-xss-di-acme"
        );
        assert_eq!(
            sanitize_export_filename("  Laporan: XSS/Acme? (2026)  "),
            "laporan-xssacme-2026"
        );
        assert_eq!(sanitize_export_filename("a  b__c---d"), "a-b-c-d");
        // Aksen Latin dipertahankan (rentang U+00C0–U+024F).
        assert_eq!(
            sanitize_export_filename("Laporan café naïve"),
            "laporan-café-naïve"
        );
        // Karakter terlarang dibuang.
        assert_eq!(
            sanitize_export_filename("a/b\\c:d*e?f\"g<h>i|j"),
            "abcdefghij"
        );
        // Maks 80 karakter.
        let long = "a".repeat(100);
        assert_eq!(sanitize_export_filename(&long).len(), 80);
        // Kosong / hanya karakter terlarang → fallback.
        assert_eq!(sanitize_export_filename(""), "laporan-bountyswarm");
        assert_eq!(sanitize_export_filename("   "), "laporan-bountyswarm");
        assert_eq!(sanitize_export_filename("///"), "laporan-bountyswarm");
        assert_eq!(sanitize_export_filename("---"), "laporan-bountyswarm");
    }

    #[test]
    fn strip_inline_links_bold_code() {
        assert_eq!(
            strip_inline("lihat [situs](https://example.com/x) ya"),
            "lihat situs (https://example.com/x) ya"
        );
        assert_eq!(
            strip_inline("tautan [x](javascript:alert) saja"),
            "tautan x saja"
        );
        // Paritas TS: regex tautan berhenti di ')' pertama, jadi URL
        // yang mengandung kurung menyisakan ')' di belakangnya.
        assert_eq!(
            strip_inline("tautan [x](javascript:alert(1)) saja"),
            "tautan x) saja"
        );
        assert_eq!(
            strip_inline("**tebal** dan *miring* dan `kode`"),
            "tebal dan miring dan kode"
        );
    }

    #[test]
    fn render_sample_markdown_produces_pdf() {
        let md = "# Laporan XSS\n\nParagraf pembuka dengan **tebal** dan \
                  [tautan](https://example.com).\n\n## Temuan\n\n- Port 22 terbuka\n- Header hilang\n\n```\nGET /cari?q=1\n```\n\n---\n\n### Penutup\n\nSelesai.";
        let bytes = render_report_pdf(md, "Laporan XSS di Acme").unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert!(bytes.len() > 1000, "ukuran PDF: {}", bytes.len());
        // Judul harus bisa ditemukan sebagai teks literal di stream PDF
        // (printpdf menulis teks tanpa kompresi stream konten).
        let title_found = bytes
            .windows(b"Laporan XSS di Acme".len())
            .any(|w| w == b"Laporan XSS di Acme");
        assert!(
            title_found,
            "judul tidak ditemukan sebagai byte literal di PDF ({} byte)",
            bytes.len()
        );
    }

    #[test]
    fn render_empty_markdown_still_valid_pdf() {
        let bytes = render_report_pdf("", "Laporan Kosong").unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert!(!bytes.is_empty());
    }

    #[test]
    fn render_long_markdown_spans_multiple_pages() {
        let mut md = String::from("# Laporan Panjang\n\n");
        for i in 0..200 {
            md.push_str(&format!(
                "Paragraf nomor {i} yang cukup panjang supaya halaman terisi dan akhirnya pindah ke halaman berikutnya bila sudah penuh.\n\n"
            ));
        }
        let bytes = render_report_pdf(&md, "Laporan Panjang").unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        // Multi-halaman → file jauh lebih besar dari satu halaman.
        assert!(bytes.len() > 5000, "ukuran PDF: {}", bytes.len());
    }

    #[test]
    fn wrap_text_never_exceeds_width() {
        let lines = wrap_text(
            "satu dua tiga empat lima enam tujuh delapan sembilan sepuluh",
            11.0,
            0.5,
            100.0,
        );
        for line in &lines {
            assert!(
                est_width_pt(line, 11.0, 0.5) <= 100.0 + 11.0,
                "baris terlalu lebar: {line}"
            );
        }
        assert!(lines.len() > 1);
    }
}
