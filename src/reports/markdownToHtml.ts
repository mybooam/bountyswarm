/**
 * Markdown → HTML minimal untuk ekspor PDF laporan.
 * Modul murni (tanpa Electron/fs) supaya bisa diuji unit.
 * Sengaja kecil: heading, bold/italic, code inline + blok, list,
 * link, garis horizontal, paragraf. Bukan parser Markdown lengkap —
 * draf laporan Reporter hanya memakai konstruksi ini.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Terapkan inline: `code`, **bold**, *italic*, [teks](url). Input sudah di-escape.
 * Hanya tautan http(s) yang dibuat jadi <a>; pola tautan lain
 * (mis. javascript:) dilucuti jadi teks biasa — tidak pernah jadi link. */
function renderInline(escaped: string): string {
  let out = escaped.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  out = out.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1');
  return out;
}

export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let inCode = false;
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine;
    if (line.trim().startsWith('```')) {
      if (inCode) {
        html.push('</code></pre>');
        inCode = false;
      } else {
        closeList();
        html.push('<pre><code>');
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      html.push(`${escapeHtml(line)}\n`);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '') {
      closeList();
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      closeList();
      html.push('<hr>');
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(trimmed);
    if (item) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${renderInline(escapeHtml(item[1]))}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${renderInline(escapeHtml(trimmed))}</p>`);
  }
  if (inCode) html.push('</code></pre>');
  closeList();
  return html.join('\n');
}

/** Nama file aman dari judul laporan (tanpa karakter terlarang OS). */
export function sanitizeExportFilename(title: string, fallback = 'laporan-bountyswarm'): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u00C0-\u024F\s_-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/** Halaman HTML lengkap (dengan CSS cetak) untuk jendela PDF tersembunyi. */
export function reportPageHtml(title: string, markdown: string): string {
  const body = markdownToHtml(markdown);
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; margin: 32px 40px; font-size: 13px; line-height: 1.6; }
  h1 { font-size: 22px; border-bottom: 2px solid #111; padding-bottom: 6px; }
  h2 { font-size: 17px; margin-top: 20px; }
  h3 { font-size: 14px; }
  code { background: #f0f0f0; padding: 1px 4px; border-radius: 3px; font-size: 12px; }
  pre { background: #f0f0f0; padding: 10px; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  ul { padding-left: 20px; }
  li { margin: 2px 0; }
  a { color: #0b5fff; }
  hr { border: none; border-top: 1px solid #ccc; margin: 16px 0; }
  .meta { color: #666; font-size: 11px; margin-bottom: 16px; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p class="meta">Dibuat oleh BountySwarm — Local Bug Bounty Command Center</p>
${body}
</body>
</html>`;
}
