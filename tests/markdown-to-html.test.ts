import { describe, it, expect } from 'vitest';
import { escapeHtml, markdownToHtml, reportPageHtml, sanitizeExportFilename } from '../src/reports/markdownToHtml';

describe('markdownToHtml', () => {
  it('heading, paragraf, bold, italic, code inline', () => {
    const html = markdownToHtml('# Judul\n\nTeks **tebal** dan *miring* plus `kode`.');
    expect(html).toContain('<h1>Judul</h1>');
    expect(html).toContain('<p>Teks <strong>tebal</strong> dan <em>miring</em> plus <code>kode</code>.</p>');
  });

  it('heading level 2/3 dan list', () => {
    const html = markdownToHtml('## Bagian\n\n- satu\n- dua\n\n### Sub');
    expect(html).toContain('<h2>Bagian</h2>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>satu</li>');
    expect(html).toContain('<li>dua</li>');
    expect(html).toContain('</ul>');
    expect(html).toContain('<h3>Sub</h3>');
  });

  it('blok kode dipertahankan + di-escape', () => {
    const html = markdownToHtml('```\n<script>alert(1)</script>\n```');
    expect(html).toContain('<pre><code>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert');
  });

  it('HTML mentah di-escape (tidak bisa menyuntik markup ke PDF)', () => {
    const html = markdownToHtml('Teks <img src=x onerror=alert(1)> biasa');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
  });

  it('link http(s) dipertahankan, link aneh tidak', () => {
    const html = markdownToHtml('Lihat [situs](https://example.com/a) dan [jahat](javascript:alert(1)).');
    expect(html).toContain('<a href="https://example.com/a">situs</a>');
    expect(html).not.toContain('javascript:');
  });

  it('garis horizontal + paragraf kosong diabaikan', () => {
    const html = markdownToHtml('A\n\n---\n\nB');
    expect(html).toContain('<hr>');
    expect(html).toContain('<p>A</p>');
    expect(html).toContain('<p>B</p>');
  });
});

describe('escapeHtml', () => {
  it('meng-escape & < > "', () => {
    expect(escapeHtml('a & b <c> "d"')).toBe('a &amp; b &lt;c&gt; &quot;d&quot;');
  });
});

describe('sanitizeExportFilename', () => {
  it('spasi jadi strip, karakter aneh dibuang', () => {
    expect(sanitizeExportFilename('XSS di Pencarian! (2026)')).toBe('xss-di-pencarian-2026');
  });

  it('judul kosong → fallback', () => {
    expect(sanitizeExportFilename('   ')).toBe('laporan-bountyswarm');
    expect(sanitizeExportFilename('!!!')).toBe('laporan-bountyswarm');
  });

  it('judul panjang dipotong 80 karakter', () => {
    expect(sanitizeExportFilename('a'.repeat(120)).length).toBe(80);
  });
});

describe('reportPageHtml', () => {
  it('halaman lengkap: judul di-escape + CSS cetak + isi terkonversi', () => {
    const page = reportPageHtml('Laporan <XSS>', '# Temuan\n\n- a');
    expect(page).toContain('<h1>Laporan &lt;XSS&gt;</h1>');
    expect(page).toContain('<style>');
    expect(page).toContain('<h1>Temuan</h1>');
    expect(page).toContain('BountySwarm');
  });
});
