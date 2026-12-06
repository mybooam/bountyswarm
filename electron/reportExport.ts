/**
 * Ekspor laporan — MAIN ONLY (Electron).
 * Markdown: tulis teks langsung ke file pilihan Bos.
 * PDF: render draf sebagai halaman HTML di jendela tersembunyi lalu
 * `webContents.printToPDF()` (API bawaan Electron, tanpa dependensi).
 * Jendela dibuat dengan sandbox:true dan dihancurkan setelah selesai.
 */
import { BrowserWindow } from 'electron';
import { writeFile } from 'node:fs/promises';
import { reportPageHtml, sanitizeExportFilename } from '../src/reports/markdownToHtml';

export function exportMarkdownText(markdown: string): string {
  return markdown.endsWith('\n') ? markdown : `${markdown}\n`;
}

export async function writeMarkdownFile(filePath: string, markdown: string): Promise<void> {
  await writeFile(filePath, exportMarkdownText(markdown), 'utf-8');
}

/** Render PDF dari draf laporan. Mengembalikan buffer PDF. */
export async function renderReportPdf(markdown: string, title: string): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    const html = reportPageHtml(title, markdown);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { marginType: 'custom', top: 48, bottom: 48, left: 48, right: 48 },
    });
    return Buffer.from(pdf);
  } finally {
    win.destroy();
  }
}

export { sanitizeExportFilename };
