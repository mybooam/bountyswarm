/**
 * Katalog pesan error main process (Fase 25) — modul murni.
 *
 * Setiap error user-facing yang dilempar main process membawa KODE,
 * bukan string Indonesia hardcode. `CodedError` menyimpan kode +
 * params; pesannya (default Bahasa Indonesia, supaya tes lama dan
 * fallback tetap jalan) diambil dari katalog ini. Di batas IPC,
 * `translateIpcError` mengubahnya jadi Error biasa dengan pesan dalam
 * bahasa aktif Bos (`currentLang` di main.ts).
 *
 * Aturan:
 * - Teks ID katalog = pesan Indonesia lama VERBATIM (supaya perilaku
 *   dan tes yang mengasersi regex pesan tidak berubah).
 * - Params dinamis ({target}, {detail}, ...) diteruskan apa adanya —
 *   biasanya sudah berbahasa Inggris (stderr tool, pesan jaringan)
 *   atau nama file/target milik Bos.
 * - Audit log TIDAK memakai katalog ini (tetap Bahasa Indonesia).
 * - Error internal (parse LLM + fallback, provider LLM, bind MCP
 *   server) sengaja tidak dikodekan: tidak pernah sampai ke UI.
 */
import type { Language } from './strings';

export type ErrorParams = Record<string, string | number>;

/**
 * Label aksi HackerOne untuk template {action}: pemanggil
 * melempar kode dengan params.action = kunci ('intent' | 'upload'
 * | 'import'), diterjemahkan di sini saat interpolasi.
 */
const H1_ACTIONS: Record<string, Record<Language, string>> = {
  intent: { id: 'Pembuatan report intent', en: 'Creating report intent' },
  upload: { id: 'Unggah lampiran', en: 'Uploading attachment' },
  import: { id: 'Impor laporan HackerOne', en: 'Importing HackerOne reports' },
};

export type ErrorCode =
  | 'app.windowNotReady'
  | 'app.commandInvalid'
  | 'plan.invalid'
  | 'plan.invalidTarget'
  | 'plan.invalidSteps'
  | 'plan.invalidStep'
  | 'plan.unknownTool'
  | 'plan.invalidTargetUrl'
  | 'plan.hostNotAllowed'
  | 'provider.unknown'
  | 'apikey.notString'
  | 'scope.unreadable'
  | 'scope.invalidJson'
  | 'scope.importFailed'
  | 'scope.outOfScope'
  | 'scope.invalidFile'
  | 'scope.programsNotArray'
  | 'scope.tooManyPrograms'
  | 'scope.invalidHandle'
  | 'scope.duplicateHandle'
  | 'scope.invalidDomains'
  | 'scope.invalidDomain'
  | 'scope.emptyTools'
  | 'scope.unknownTool'
  | 'templates.updateInProgress'
  | 'approval.invalidArgs'
  | 'approval.notFound'
  | 'approval.pendingExists'
  | 'mcp.notRunning'
  | 'mcp.unreachable'
  | 'mcp.unauthorized'
  | 'mcp.error'
  | 'mcp.noContent'
  | 'mcp.nonJson'
  | 'mcp.listFailed'
  | 'toolrun.invalidArgs'
  | 'toolrun.unknownTool'
  | 'toolrun.invalidStep'
  | 'toolrun.targetInvalid'
  | 'scan.alreadyRunning'
  | 'report.invalidLength'
  | 'report.invalidArgs'
  | 'report.invalidFormat'
  | 'report.pdfFailed'
  | 'h1.invalidCredsType'
  | 'h1.invalidUsername'
  | 'h1.invalidToken'
  | 'h1.invalidReportUrl'
  | 'h1.invalidSubmitArgs'
  | 'h1.invalidSubmitFields'
  | 'h1.invalidAttachmentPaths'
  | 'h1.tooManyAttachments'
  | 'h1.attachmentNotFound'
  | 'h1.attachmentTooLarge'
  | 'h1.missingCreds'
  | 'h1.corruptCreds'
  | 'h1.incompleteCreds'
  | 'h1.invalidTeamHandle'
  | 'h1.invalidTitle'
  | 'h1.contentTooShort'
  | 'h1.badCredentials'
  | 'h1.rejected422'
  | 'h1.submitRejected422'
  | 'h1.submitRejected422Hint'
  | 'h1.httpStatus'
  | 'h1.httpError'
  | 'h1.notFound'
  | 'h1.noReportId'
  | 'h1.timeout'
  | 'h1.unreachable'
  | 'h1.noAttachments'
  | 'h1.tooManyAttachmentsChosen'
  | 'h1.invalidAttachmentName'
  | 'h1.emptyAttachment'
  | 'h1.attachmentTooLargeDetailed'
  | 'h1.noIntentId'
  | 'h1.intentFailed'
  | 'h1.noAttachmentIds'
  | 'h1.uploadTimeout'
  | 'h1.uploadFailed'
  | 'h1.invalidResponse'
  | 'h1.invalidResponseList'
  | 'h1reports.invalid'
  | 'h1reports.tooMany'
  | 'h1reports.invalidEntry'
  | 'h1reports.unreadable'
  | 'h1reports.invalidJson'
  | 'history.unreadable'
  | 'history.invalidJson'
  | 'history.notArray'
  | 'history.invalidId'
  | 'settings.unreadable'
  | 'settings.invalidJson'
  | 'schedules.invalidJson'
  | 'audit.unreadable'
  | 'schedule.invalid'
  | 'schedule.invalidName'
  | 'schedule.emptyTarget'
  | 'schedule.invalidTarget'
  | 'schedule.emptyTools'
  | 'schedule.unknownTool'
  | 'schedule.nucleiNeedsUrl'
  | 'schedule.sqlmapNeedsParam'
  | 'schedule.invalidCadence'
  | 'schedule.invalidTime'
  | 'schedule.weeklyNeedsDay'
  | 'schedule.invalidDays'
  | 'schedule.fileInvalid'
  | 'schedule.fileNotArray'
  | 'schedule.tooMany'
  | 'schedule.duplicateId'
  | 'schedule.invalidTimeFormat'
  | 'schedule.maxReached'
  | 'schedule.invalidId'
  | 'schedule.invalidIdRun'
  | 'schedule.notFound'
  | 'backup.notArray'
  | 'backup.tooManyScans'
  | 'backup.scanNotObject'
  | 'backup.scanInvalidId'
  | 'backup.scanInvalidCreatedAt'
  | 'backup.scanInvalidTarget'
  | 'backup.scanInvalidSource'
  | 'backup.scanInvalidArrays'
  | 'backup.scanInvalidFinding'
  | 'backup.scanInvalidReport'
  | 'backup.settingsNotObject'
  | 'backup.settingsInvalidFlag'
  | 'backup.settingsInvalidTheme'
  | 'backup.settingsInvalidFocus'
  | 'backup.auditNotArray'
  | 'backup.auditTooMany'
  | 'backup.auditInvalidLine'
  | 'backup.notObject'
  | 'backup.wrongApp'
  | 'backup.unsupportedVersion'
  | 'backup.invalidExportedAt'
  | 'backup.invalidJson'
  | 'backup.scopeInvalid'
  | 'backup.historyInvalid'
  | 'backup.schedulesInvalid'
  | 'backup.settingsInvalid'
  | 'backup.auditInvalid'
  | 'nmap.argsNotObject'
  | 'nmap.targetNotAllowed'
  | 'nmap.invalidPorts'
  | 'nmap.portOutOfRange'
  | 'nmap.tooManyPorts'
  | 'nuclei.targetNotString'
  | 'nuclei.invalidUrl'
  | 'nuclei.httpOnly'
  | 'nuclei.urlHasCredentials'
  | 'nuclei.hostNotAllowed'
  | 'nuclei.templatesTooLong'
  | 'nuclei.noDotDot'
  | 'nuclei.invalidTemplateChars'
  | 'nuclei.unknownSeverity'
  | 'sqlmap.targetNotString'
  | 'sqlmap.invalidUrl'
  | 'sqlmap.httpOnly'
  | 'sqlmap.urlHasCredentials'
  | 'sqlmap.hostNotAllowed'
  | 'sqlmap.needsParam'
  | 'tool.nmapNotInstalled'
  | 'tool.nmapTimeout'
  | 'tool.nmapFailed'
  | 'tool.nucleiNotInstalled'
  | 'tool.nucleiTimeout'
  | 'tool.nucleiFailed'
  | 'tool.sqlmapNotInstalled'
  | 'tool.sqlmapTimeout'
  | 'tool.sqlmapFailed'
  | 'update.nothingToDownload'
  | 'update.nothingDownloaded'
  | 'executor.toolUnavailable'
  | 'executor.invalidArgs'
  | 'executor.deniedByBoss'
  | 'executor.failedNoMessage'
  | 'theme.notObject'
  | 'theme.wrongApp'
  | 'theme.wrongKind'
  | 'theme.unsupportedVersion'
  | 'theme.invalidExportedAt'
  | 'theme.invalidTheme'
  | 'theme.invalidAccent'
  | 'theme.invalidPanelThemes'
  | 'theme.invalidHighContrast'
  | 'theme.invalidFontSize'
  | 'theme.invalidJson';

/** Interpolasi {var} + plural sederhana ('a|b', pilih dari params.n) — pola yang sama dengan t() di strings.ts. */
function format(template: string, params?: ErrorParams): string {
  let value = template;
  if (value.includes('|')) {
    const [one, many] = value.split('|');
    value = params && typeof params.n === 'number' && params.n === 1 ? one : (many ?? one);
  }
  return value.replace(/\{(\w+)\}/g, (_m, name: string) =>
    params && name in params ? String(params[name]) : `{${name}}`,
  );
}

const ID: Record<ErrorCode, string> = {
  'app.windowNotReady': 'Jendela utama belum siap.',
  'app.commandInvalid': 'Perintah tidak valid (3–2000 karakter, tanpa karakter kontrol).',
  'plan.invalid': 'run-full-scan: rencana tidak valid.',
  'plan.invalidTarget': 'run-full-scan: target rencana tidak valid.',
  'plan.invalidSteps': 'run-full-scan: steps rencana tidak valid.',
  'plan.invalidStep': 'run-full-scan: langkah rencana tidak valid.',
  'plan.unknownTool': 'run-full-scan: tool tidak dikenal: {tool}.',
  'plan.invalidTargetUrl': 'run-full-scan: target nuclei/sqlmap harus URL http(s) dengan host yang diizinkan.',
  'plan.hostNotAllowed': 'host tidak diizinkan',
  'provider.unknown': 'Provider tidak dikenal.',
  'apikey.notString': 'API key harus string.',
  'scope.unreadable': 'Scope: file scope.json tidak bisa dibaca/divalidasi ({detail}).',
  'scope.invalidJson': 'Impor gagal: file bukan JSON yang valid.',
  'scope.importFailed': 'Impor gagal: {detail}.',
  'scope.outOfScope':
    'Target {host} di luar scope program untuk tool {tool}. Tambahkan program (domain + tool) di Pengaturan → Scope Program, atau pilih target localhost untuk pengujian lokal.',
  'scope.invalidFile': 'Scope: file harus objek {programs: [...]}.',
  'scope.programsNotArray': 'Scope: programs harus array.',
  'scope.tooManyPrograms': 'Scope: maksimal {max} program.',
  'scope.invalidHandle': 'Scope program #{index}: handle tidak valid (huruf kecil/angka/-/_, 2–64 karakter).',
  'scope.duplicateHandle': 'Scope: handle duplikat: {handle}.',
  'scope.invalidDomains': 'Scope {handle}: domains harus array 1–100 entri.',
  'scope.invalidDomain': 'Scope {handle}: domain tidak valid: {domain}.',
  'scope.emptyTools': 'Scope {handle}: tools tidak boleh kosong.',
  'scope.unknownTool': 'Scope {handle}: tool tidak dikenal: {tool}.',
  'templates.updateInProgress': 'Unduhan template sedang berjalan — tunggu sampai selesai.',
  'approval.invalidArgs': 'resolve-approval: argumen tidak valid.',
  'approval.notFound': 'Tidak ada permintaan persetujuan dengan ID itu (mungkin sudah kedaluwarsa).',
  'approval.pendingExists': 'Ada permintaan persetujuan lain yang sedang menunggu — selesaikan dulu.',
  'mcp.notRunning': 'MCP server belum berjalan — restart aplikasi.',
  'mcp.unreachable': 'Tidak bisa mencapai MCP server: {detail}',
  'mcp.unauthorized': 'MCP server menolak Bearer token (401).',
  'mcp.error': 'MCP error: {detail}',
  'mcp.noContent': 'MCP mengembalikan respons tanpa content.',
  'mcp.nonJson': 'MCP mengembalikan content bukan-JSON.',
  'mcp.listFailed': 'MCP tools/list gagal: HTTP {status}.',
  'toolrun.invalidArgs': 'request-tool-run: argumen tidak valid.',
  'toolrun.unknownTool': 'Tool tidak dikenal: {tool}.',
  'toolrun.invalidStep': 'request-tool-run: stepId/target tidak valid.',
  'toolrun.targetInvalid': 'request-tool-run: target tidak valid.',
  'scan.alreadyRunning': 'Scan sedang berjalan — tunggu sampai selesai.',
  'report.invalidLength': 'Laporan tidak valid (50–100.000 karakter).',
  'report.invalidArgs': 'export-report: argumen tidak valid.',
  'report.invalidFormat': 'export-report: format harus "md" atau "pdf".',
  'report.pdfFailed': 'Gagal membuat PDF laporan.',
  'h1.invalidCredsType': 'Username + API token wajib string.',
  'h1.invalidUsername': 'API username HackerOne tidak valid.',
  'h1.invalidToken': 'API token HackerOne tidak valid (panjang 8–512).',
  'h1.invalidReportUrl': 'URL laporan HackerOne tidak valid.',
  'h1.invalidSubmitArgs': 'submit-report-hackerone: argumen tidak valid.',
  'h1.invalidSubmitFields': 'submit-report-hackerone: teamHandle/title/markdown wajib string.',
  'h1.invalidAttachmentPaths': 'submit-report-hackerone: attachmentPaths harus daftar path file.',
  'h1.tooManyAttachments': 'Maksimal {max} lampiran per laporan.',
  'h1.attachmentNotFound': 'Lampiran tidak ditemukan: {name}',
  'h1.attachmentTooLarge': 'Lampiran "{name}" terlalu besar (maks {max} MB).',
  'h1.missingCreds': 'Kredensial HackerOne belum disimpan. Isi username + API token di Pengaturan.',
  'h1.corruptCreds': 'Kredensial HackerOne tersimpan rusak — simpan ulang di Pengaturan.',
  'h1.incompleteCreds': 'Kredensial HackerOne tidak lengkap (butuh username + API token).',
  'h1.invalidTeamHandle': 'team_handle program HackerOne wajib diisi (contoh: nama program di URL hackerone.com/nama-program).',
  'h1.invalidTitle': 'Judul laporan wajib diisi (maks 500 karakter).',
  'h1.contentTooShort': 'Isi laporan (vulnerability_information) terlalu pendek.',
  'h1.badCredentials': 'HackerOne menolak kredensial (401/403). Periksa API username + token di Pengaturan.',
  'h1.rejected422': '{action} ditolak (422){detail}',
  'h1.submitRejected422': 'HackerOne menolak laporan (422){detail}',
  'h1.submitRejected422Hint': 'HackerOne menolak laporan (422). Periksa team_handle program.',
  'h1.httpStatus': 'HackerOne HTTP {status}{detail}.',
  'h1.httpError': '{action} gagal (HTTP {status}).',
  'h1.notFound': '{action} gagal: tidak ditemukan (404).',
  'h1.noReportId': 'HackerOne mengembalikan respons tanpa ID laporan.',
  'h1.timeout': 'HackerOne kehabisan waktu ({seconds} detik).',
  'h1.unreachable': 'Tidak bisa mencapai HackerOne: {detail}',
  'h1.noAttachments': 'Tidak ada lampiran yang dipilih.',
  'h1.tooManyAttachmentsChosen': 'Maksimal {max} lampiran per laporan (dipilih {count}).',
  'h1.invalidAttachmentName': 'Nama lampiran tidak valid: "{name}".',
  'h1.emptyAttachment': 'Lampiran "{name}" kosong (0 byte).',
  'h1.attachmentTooLargeDetailed': 'Lampiran "{name}" terlalu besar ({size} MB, maks {max} MB).',
  'h1.noIntentId': 'HackerOne mengembalikan intent tanpa ID.',
  'h1.intentFailed': 'Tidak bisa membuat report intent: {detail}',
  'h1.noAttachmentIds': 'HackerOne tidak mengembalikan ID lampiran.',
  'h1.uploadTimeout': 'Unggah lampiran kehabisan waktu ({seconds} detik).',
  'h1.uploadFailed': 'Tidak bisa mengunggah lampiran: {detail}',
  'h1.invalidResponse': 'Respons HackerOne tidak valid (bukan objek).',
  'h1.invalidResponseList': 'Respons HackerOne tidak valid (bukan daftar laporan).',
  'h1reports.invalid': 'Laporan HackerOne tersimpan rusak (bukan daftar).',
  'h1reports.tooMany': 'Terlalu banyak laporan tersimpan (maks {max}).',
  'h1reports.invalidEntry': 'Laporan tersimpan #{index} tidak valid.',
  'h1reports.unreadable': 'Laporan HackerOne tidak bisa dibaca: {detail}',
  'h1reports.invalidJson': 'Laporan HackerOne rusak (bukan JSON yang valid).',
  'history.unreadable': 'Riwayat scan tidak bisa dibaca: {detail}',
  'history.invalidJson': 'Riwayat scan rusak (bukan JSON yang valid).',
  'history.notArray': 'Riwayat scan rusak (bukan daftar).',
  'history.invalidId': 'delete-scan: id wajib string.',
  'settings.unreadable': 'Pengaturan tidak bisa dibaca: {detail}',
  'settings.invalidJson': 'Pengaturan rusak (bukan JSON yang valid).',
  'schedules.invalidJson': 'File jadwal rusak: bukan JSON yang valid.',
  'audit.unreadable': 'Audit log tidak bisa dibaca: {detail}',
  'schedule.invalid': 'Jadwal tidak valid.',
  'schedule.invalidName': 'Nama jadwal wajib 1–100 karakter.',
  'schedule.emptyTarget': 'Target jadwal wajib diisi.',
  'schedule.invalidTarget': 'Target tidak valid atau tidak diizinkan: {target}.',
  'schedule.emptyTools': 'Pilih minimal satu tool (nmap/nuclei/sqlmap).',
  'schedule.unknownTool': 'Tool tidak dikenal: {tool}.',
  'schedule.nucleiNeedsUrl': 'Nuclei/sqlmap butuh target berupa URL http(s).',
  'schedule.sqlmapNeedsParam': 'SQLMap butuh URL dengan parameter GET (mis. ?id=1).',
  'schedule.invalidCadence': 'Frekuensi harus "daily" atau "weekly".',
  'schedule.invalidTime': 'Jam harus format HH:MM (mis. 02:00).',
  'schedule.weeklyNeedsDay': 'Jadwal mingguan butuh minimal satu hari.',
  'schedule.invalidDays': 'Hari jadwal mingguan tidak valid (0=Minggu … 6=Sabtu).',
  'schedule.fileInvalid': 'File jadwal rusak: bukan objek.',
  'schedule.fileNotArray': 'File jadwal rusak: "schedules" harus array.',
  'schedule.tooMany': 'Maksimal {max} jadwal.',
  'schedule.duplicateId': 'ID jadwal duplikat: {id}.',
  'schedule.invalidTimeFormat': 'Jam jadwal tidak valid (format HH:MM).',
  'schedule.maxReached': 'Maksimal 20 jadwal.',
  'schedule.invalidId': 'delete-schedule: id wajib string.',
  'schedule.invalidIdRun': 'run-schedule-now: id wajib string.',
  'schedule.notFound': 'Jadwal tidak ditemukan.',
  'backup.notArray': 'Riwayat: bukan daftar.',
  'backup.tooManyScans': 'Riwayat: maksimal {max} entri.',
  'backup.scanNotObject': 'Riwayat entri #{index}: bukan objek.',
  'backup.scanInvalidId': 'Riwayat entri #{index}: id tidak valid.',
  'backup.scanInvalidCreatedAt': 'Riwayat entri #{index}: createdAt tidak valid.',
  'backup.scanInvalidTarget': 'Riwayat entri #{index}: target tidak valid.',
  'backup.scanInvalidSource': 'Riwayat entri #{index}: source tidak valid.',
  'backup.scanInvalidArrays': 'Riwayat entri #{index}: steps/findings/discarded harus array.',
  'backup.scanInvalidFinding': 'Riwayat entri #{index}: temuan tidak valid (judul/severity).',
  'backup.scanInvalidReport': 'Riwayat entri #{index}: reportMarkdown tidak valid.',
  'backup.settingsNotObject': 'Pengaturan: bukan objek.',
  'backup.settingsInvalidFlag': 'Pengaturan: notificationsEnabled harus boolean.',
  'backup.settingsInvalidTheme': 'Pengaturan: theme tidak dikenal.',
  'backup.settingsInvalidFocus': 'Pengaturan: focusMode harus boolean.',
  'backup.auditNotArray': 'Audit log: bukan daftar.',
  'backup.auditTooMany': 'Audit log: maksimal {max} baris.',
  'backup.auditInvalidLine': 'Audit log baris #{index}: ts/event tidak valid.',
  'backup.notObject': 'File cadangan bukan objek JSON.',
  'backup.wrongApp': 'File ini bukan cadangan BountySwarm (app tidak cocok).',
  'backup.unsupportedVersion': 'Versi cadangan tidak didukung: {version} (didukung: {supported}).',
  'backup.invalidExportedAt': 'exportedAt tidak valid.',
  'backup.invalidJson': 'File bukan JSON yang valid.',
  'backup.scopeInvalid': 'Scope tidak valid.',
  'backup.historyInvalid': 'Riwayat tidak valid.',
  'backup.schedulesInvalid': 'Jadwal tidak valid.',
  'backup.settingsInvalid': 'Pengaturan tidak valid.',
  'backup.auditInvalid': 'Audit log tidak valid.',
  'nmap.argsNotObject': 'Argumen nmap harus berupa objek.',
  'nmap.targetNotAllowed': 'Target tidak diizinkan: {target}.',
  'nmap.invalidPorts': 'Format ports tidak valid: {ports}. Contoh: 80,443 atau 1-1024.',
  'nmap.portOutOfRange': 'Nomor port di luar rentang 1–65535: {ports}.',
  'nmap.tooManyPorts': 'Terlalu banyak port (maks {max} per pemindaian).',
  'nuclei.targetNotString': 'Nuclei: targetUrl harus string URL.',
  'nuclei.invalidUrl': 'Nuclei: targetUrl bukan URL yang valid (contoh: http://localhost:8080).',
  'nuclei.httpOnly': 'Nuclei: hanya http:// dan https:// yang diizinkan.',
  'nuclei.urlHasCredentials': 'Nuclei: URL tidak boleh berisi kredensial.',
  'nuclei.hostNotAllowed': 'Nuclei: host target tidak diizinkan: {host}.',
  'nuclei.templatesTooLong': 'Nuclei: templates terlalu panjang.',
  'nuclei.noDotDot': 'Nuclei: templates tidak boleh berisi "..".',
  'nuclei.invalidTemplateChars': 'Nuclei: templates hanya boleh berisi huruf, angka, /, _, ,, ., -, :, \\, spasi, (, ).',
  'nuclei.unknownSeverity': 'Nuclei: severity tidak dikenal: {severity}.',
  'sqlmap.targetNotString': 'SQLMap: targetUrl harus string URL.',
  'sqlmap.invalidUrl': 'SQLMap: targetUrl bukan URL yang valid (contoh: http://localhost:8080/cari?q=1).',
  'sqlmap.httpOnly': 'SQLMap: hanya http:// dan https:// yang diizinkan.',
  'sqlmap.urlHasCredentials': 'SQLMap: URL tidak boleh berisi kredensial.',
  'sqlmap.hostNotAllowed': 'SQLMap: host target tidak diizinkan: {host}.',
  'sqlmap.needsParam': 'SQLMap: URL butuh minimal satu parameter GET (contoh: ?q=1).',
  'tool.nmapNotInstalled':
    'nmap tidak terpasang di mesin ini. Pasang dengan: sudo apt install nmap (Debian/Ubuntu) atau brew install nmap (macOS), lalu coba lagi.',
  'tool.nmapTimeout': 'nmap kehabisan waktu (120 detik) — persempit rentang port.',
  'tool.nmapFailed': 'nmap gagal: {detail}',
  'tool.nucleiNotInstalled':
    'nuclei tidak terpasang di mesin ini. Pasang dari https://github.com/projectdiscovery/nuclei/releases (unduh linux_amd64.zip, letakkan biner di PATH), lalu coba lagi.',
  'tool.nucleiTimeout': 'nuclei kehabisan waktu (180 detik) — persempit template/target.',
  'tool.nucleiFailed': 'nuclei gagal: {detail}',
  'tool.sqlmapNotInstalled':
    'sqlmap tidak terpasang di mesin ini. Pasang dengan: pip install sqlmap (lalu pastikan `sqlmap` ada di PATH), lalu coba lagi.',
  'tool.sqlmapTimeout': 'sqlmap kehabisan waktu (300 detik) — persempit target/parameter.',
  'tool.sqlmapFailed': 'sqlmap gagal: {detail}',
  'update.nothingToDownload': 'Tidak ada pembaruan yang bisa diunduh.',
  'update.nothingDownloaded': 'Belum ada pembaruan yang sudah diunduh.',
  'executor.toolUnavailable': 'Tool {tool} belum tersedia.',
  'executor.invalidArgs': 'Argumen tool tidak valid.',
  'executor.deniedByBoss': 'Bos menolak — tool tidak dijalankan.',
  'executor.failedNoMessage': 'Tool gagal tanpa pesan.',
  'theme.notObject': 'File tema bukan objek JSON.',
  'theme.wrongApp': 'File ini bukan tema BountySwarm (app tidak cocok).',
  'theme.wrongKind': 'File ini bukan file tema (kind harus "theme").',
  'theme.unsupportedVersion': 'Versi file tema tidak didukung: {version} (didukung: {supported}).',
  'theme.invalidExportedAt': 'File tema: exportedAt tidak valid.',
  'theme.invalidTheme': 'File tema: theme tidak dikenal.',
  'theme.invalidAccent': 'File tema: accent tidak valid.',
  'theme.invalidPanelThemes': 'File tema: panelThemes tidak valid.',
  'theme.invalidHighContrast': 'File tema: highContrast tidak valid (harus auto/on/off atau true/false).',
  'theme.invalidFontSize': 'File tema: fontSize tidak valid (harus small/medium/large/xlarge).',
  'theme.invalidJson': 'File tema bukan JSON yang valid.',
};

const EN: Record<ErrorCode, string> = {
  'app.windowNotReady': 'Main window is not ready.',
  'app.commandInvalid': 'Invalid command (3–2000 characters, no control characters).',
  'plan.invalid': 'run-full-scan: invalid plan.',
  'plan.invalidTarget': 'run-full-scan: invalid plan target.',
  'plan.invalidSteps': 'run-full-scan: invalid plan steps.',
  'plan.invalidStep': 'run-full-scan: invalid plan step.',
  'plan.unknownTool': 'run-full-scan: unknown tool: {tool}.',
  'plan.invalidTargetUrl': 'run-full-scan: nuclei/sqlmap target must be an http(s) URL with an allowed host.',
  'plan.hostNotAllowed': 'host not allowed',
  'provider.unknown': 'Unknown provider.',
  'apikey.notString': 'API key must be a string.',
  'scope.unreadable': 'Scope: scope.json could not be read/validated ({detail}).',
  'scope.invalidJson': 'Import failed: file is not valid JSON.',
  'scope.importFailed': 'Import failed: {detail}.',
  'scope.outOfScope':
    'Target {host} is outside the program scope for tool {tool}. Add a program (domain + tool) in Settings → Program Scope, or pick a localhost target for local testing.',
  'scope.invalidFile': 'Scope: file must be an object {programs: [...]}.',
  'scope.programsNotArray': 'Scope: programs must be an array.',
  'scope.tooManyPrograms': 'Scope: maximum {max} programs.',
  'scope.invalidHandle': 'Scope program #{index}: invalid handle (lowercase letters/digits/-/_, 2–64 characters).',
  'scope.duplicateHandle': 'Scope: duplicate handle: {handle}.',
  'scope.invalidDomains': 'Scope {handle}: domains must be an array of 1–100 entries.',
  'scope.invalidDomain': 'Scope {handle}: invalid domain: {domain}.',
  'scope.emptyTools': 'Scope {handle}: tools must not be empty.',
  'scope.unknownTool': 'Scope {handle}: unknown tool: {tool}.',
  'templates.updateInProgress': 'Template download is already running — please wait for it to finish.',
  'approval.invalidArgs': 'resolve-approval: invalid arguments.',
  'approval.notFound': 'No approval request with that ID (it may have expired).',
  'approval.pendingExists': 'Another approval request is still pending — resolve it first.',
  'mcp.notRunning': 'MCP server is not running — restart the app.',
  'mcp.unreachable': 'Cannot reach the MCP server: {detail}',
  'mcp.unauthorized': 'MCP server rejected the Bearer token (401).',
  'mcp.error': 'MCP error: {detail}',
  'mcp.noContent': 'MCP returned a response without content.',
  'mcp.nonJson': 'MCP returned non-JSON content.',
  'mcp.listFailed': 'MCP tools/list failed: HTTP {status}.',
  'toolrun.invalidArgs': 'request-tool-run: invalid arguments.',
  'toolrun.unknownTool': 'Unknown tool: {tool}.',
  'toolrun.invalidStep': 'request-tool-run: invalid stepId/target.',
  'toolrun.targetInvalid': 'request-tool-run: invalid target.',
  'scan.alreadyRunning': 'A scan is already running — please wait for it to finish.',
  'report.invalidLength': 'Invalid report (50–100,000 characters).',
  'report.invalidArgs': 'export-report: invalid arguments.',
  'report.invalidFormat': 'export-report: format must be "md" or "pdf".',
  'report.pdfFailed': 'Failed to generate the report PDF.',
  'h1.invalidCredsType': 'Username + API token must be strings.',
  'h1.invalidUsername': 'Invalid HackerOne API username.',
  'h1.invalidToken': 'Invalid HackerOne API token (length 8–512).',
  'h1.invalidReportUrl': 'Invalid HackerOne report URL.',
  'h1.invalidSubmitArgs': 'submit-report-hackerone: invalid arguments.',
  'h1.invalidSubmitFields': 'submit-report-hackerone: teamHandle/title/markdown must be strings.',
  'h1.invalidAttachmentPaths': 'submit-report-hackerone: attachmentPaths must be a list of file paths.',
  'h1.tooManyAttachments': 'Maximum {max} attachments per report.',
  'h1.attachmentNotFound': 'Attachment not found: {name}',
  'h1.attachmentTooLarge': 'Attachment "{name}" is too large (max {max} MB).',
  'h1.missingCreds': 'HackerOne credentials are not saved yet. Enter your API username + token in Settings.',
  'h1.corruptCreds': 'Saved HackerOne credentials are corrupt — save them again in Settings.',
  'h1.incompleteCreds': 'HackerOne credentials are incomplete (username + API token required).',
  'h1.invalidTeamHandle': 'HackerOne program team_handle is required (e.g. the program name in the hackerone.com/program-name URL).',
  'h1.invalidTitle': 'Report title is required (max 500 characters).',
  'h1.contentTooShort': 'Report content (vulnerability_information) is too short.',
  'h1.badCredentials': 'HackerOne rejected the credentials (401/403). Check your API username + token in Settings.',
  'h1.rejected422': '{action} was rejected (422){detail}',
  'h1.submitRejected422': 'HackerOne rejected the report (422){detail}',
  'h1.submitRejected422Hint': 'HackerOne rejected the report (422). Check the program team_handle.',
  'h1.httpStatus': 'HackerOne HTTP {status}{detail}.',
  'h1.httpError': '{action} failed (HTTP {status}).',
  'h1.notFound': '{action} failed: not found (404).',
  'h1.noReportId': 'HackerOne returned a response without a report ID.',
  'h1.timeout': 'HackerOne timed out ({seconds} seconds).',
  'h1.unreachable': 'Cannot reach HackerOne: {detail}',
  'h1.noAttachments': 'No attachments selected.',
  'h1.tooManyAttachmentsChosen': 'Maximum {max} attachments per report ({count} selected).',
  'h1.invalidAttachmentName': 'Invalid attachment name: "{name}".',
  'h1.emptyAttachment': 'Attachment "{name}" is empty (0 bytes).',
  'h1.attachmentTooLargeDetailed': 'Attachment "{name}" is too large ({size} MB, max {max} MB).',
  'h1.noIntentId': 'HackerOne returned an intent without an ID.',
  'h1.intentFailed': 'Cannot create report intent: {detail}',
  'h1.noAttachmentIds': 'HackerOne did not return attachment IDs.',
  'h1.uploadTimeout': 'Attachment upload timed out ({seconds} seconds).',
  'h1.uploadFailed': 'Cannot upload attachment: {detail}',
  'h1.invalidResponse': 'Invalid HackerOne response (not an object).',
  'h1.invalidResponseList': 'Invalid HackerOne response (not a report list).',
  'h1reports.invalid': 'Saved HackerOne reports are corrupt (not a list).',
  'h1reports.tooMany': 'Too many saved reports (max {max}).',
  'h1reports.invalidEntry': 'Saved report #{index} is invalid.',
  'h1reports.unreadable': 'HackerOne reports could not be read: {detail}',
  'h1reports.invalidJson': 'HackerOne reports are corrupt (not valid JSON).',
  'history.unreadable': 'Scan history could not be read: {detail}',
  'history.invalidJson': 'Scan history is corrupt (not valid JSON).',
  'history.notArray': 'Scan history is corrupt (not a list).',
  'history.invalidId': 'delete-scan: id must be a string.',
  'settings.unreadable': 'Settings could not be read: {detail}',
  'settings.invalidJson': 'Settings are corrupt (not valid JSON).',
  'schedules.invalidJson': 'Schedule file is corrupt (not valid JSON).',
  'audit.unreadable': 'Audit log could not be read: {detail}',
  'schedule.invalid': 'Invalid schedule.',
  'schedule.invalidName': 'Schedule name must be 1–100 characters.',
  'schedule.emptyTarget': 'Schedule target is required.',
  'schedule.invalidTarget': 'Invalid or disallowed target: {target}.',
  'schedule.emptyTools': 'Pick at least one tool (nmap/nuclei/sqlmap).',
  'schedule.unknownTool': 'Unknown tool: {tool}.',
  'schedule.nucleiNeedsUrl': 'Nuclei/sqlmap need an http(s) URL target.',
  'schedule.sqlmapNeedsParam': 'SQLMap needs a URL with a GET parameter (e.g. ?id=1).',
  'schedule.invalidCadence': 'Frequency must be "daily" or "weekly".',
  'schedule.invalidTime': 'Time must be HH:MM (e.g. 02:00).',
  'schedule.weeklyNeedsDay': 'A weekly schedule needs at least one day.',
  'schedule.invalidDays': 'Invalid weekly schedule days (0=Sunday … 6=Saturday).',
  'schedule.fileInvalid': 'Schedule file is corrupt: not an object.',
  'schedule.fileNotArray': 'Schedule file is corrupt: "schedules" must be an array.',
  'schedule.tooMany': 'Maximum {max} schedules.',
  'schedule.duplicateId': 'Duplicate schedule ID: {id}.',
  'schedule.invalidTimeFormat': 'Invalid schedule time (HH:MM format).',
  'schedule.maxReached': 'Maximum 20 schedules.',
  'schedule.invalidId': 'delete-schedule: id must be a string.',
  'schedule.invalidIdRun': 'run-schedule-now: id must be a string.',
  'schedule.notFound': 'Schedule not found.',
  'backup.notArray': 'History: not a list.',
  'backup.tooManyScans': 'History: maximum {max} entries.',
  'backup.scanNotObject': 'History entry #{index}: not an object.',
  'backup.scanInvalidId': 'History entry #{index}: invalid id.',
  'backup.scanInvalidCreatedAt': 'History entry #{index}: invalid createdAt.',
  'backup.scanInvalidTarget': 'History entry #{index}: invalid target.',
  'backup.scanInvalidSource': 'History entry #{index}: invalid source.',
  'backup.scanInvalidArrays': 'History entry #{index}: steps/findings/discarded must be arrays.',
  'backup.scanInvalidFinding': 'History entry #{index}: invalid finding (title/severity).',
  'backup.scanInvalidReport': 'History entry #{index}: invalid reportMarkdown.',
  'backup.settingsNotObject': 'Settings: not an object.',
  'backup.settingsInvalidFlag': 'Settings: notificationsEnabled must be a boolean.',
  'backup.settingsInvalidTheme': 'Settings: unknown theme.',
  'backup.settingsInvalidFocus': 'Settings: focusMode must be a boolean.',
  'backup.auditNotArray': 'Audit log: not a list.',
  'backup.auditTooMany': 'Audit log: maximum {max} lines.',
  'backup.auditInvalidLine': 'Audit log line #{index}: invalid ts/event.',
  'backup.notObject': 'Backup file is not a JSON object.',
  'backup.wrongApp': 'This is not a BountySwarm backup (app mismatch).',
  'backup.unsupportedVersion': 'Unsupported backup version: {version} (supported: {supported}).',
  'backup.invalidExportedAt': 'Invalid exportedAt.',
  'backup.invalidJson': 'File is not valid JSON.',
  'backup.scopeInvalid': 'Invalid scope.',
  'backup.historyInvalid': 'Invalid history.',
  'backup.schedulesInvalid': 'Invalid schedules.',
  'backup.settingsInvalid': 'Invalid settings.',
  'backup.auditInvalid': 'Invalid audit log.',
  'nmap.argsNotObject': 'nmap arguments must be an object.',
  'nmap.targetNotAllowed': 'Target not allowed: {target}.',
  'nmap.invalidPorts': 'Invalid ports format: {ports}. Example: 80,443 or 1-1024.',
  'nmap.portOutOfRange': 'Port number outside 1–65535: {ports}.',
  'nmap.tooManyPorts': 'Too many ports (max {max} per scan).',
  'nuclei.targetNotString': 'Nuclei: targetUrl must be a URL string.',
  'nuclei.invalidUrl': 'Nuclei: targetUrl is not a valid URL (e.g. http://localhost:8080).',
  'nuclei.httpOnly': 'Nuclei: only http:// and https:// are allowed.',
  'nuclei.urlHasCredentials': 'Nuclei: URL must not contain credentials.',
  'nuclei.hostNotAllowed': 'Nuclei: target host not allowed: {host}.',
  'nuclei.templatesTooLong': 'Nuclei: templates too long.',
  'nuclei.noDotDot': 'Nuclei: templates must not contain "..".',
  'nuclei.invalidTemplateChars': 'Nuclei: templates may only contain letters, digits, /, _, ,, ., -, :, \\, spaces, (, ).',
  'nuclei.unknownSeverity': 'Nuclei: unknown severity: {severity}.',
  'sqlmap.targetNotString': 'SQLMap: targetUrl must be a URL string.',
  'sqlmap.invalidUrl': 'SQLMap: targetUrl is not a valid URL (e.g. http://localhost:8080/search?q=1).',
  'sqlmap.httpOnly': 'SQLMap: only http:// and https:// are allowed.',
  'sqlmap.urlHasCredentials': 'SQLMap: URL must not contain credentials.',
  'sqlmap.hostNotAllowed': 'SQLMap: target host not allowed: {host}.',
  'sqlmap.needsParam': 'SQLMap: URL needs at least one GET parameter (e.g. ?q=1).',
  'tool.nmapNotInstalled':
    'nmap is not installed on this machine. Install it with: sudo apt install nmap (Debian/Ubuntu) or brew install nmap (macOS), then try again.',
  'tool.nmapTimeout': 'nmap timed out (120 seconds) — narrow the port range.',
  'tool.nmapFailed': 'nmap failed: {detail}',
  'tool.nucleiNotInstalled':
    'nuclei is not installed on this machine. Install it from https://github.com/projectdiscovery/nuclei/releases (download linux_amd64.zip, put the binary in PATH), then try again.',
  'tool.nucleiTimeout': 'nuclei timed out (180 seconds) — narrow the templates/target.',
  'tool.nucleiFailed': 'nuclei failed: {detail}',
  'tool.sqlmapNotInstalled':
    'sqlmap is not installed on this machine. Install it with: pip install sqlmap (then make sure `sqlmap` is in PATH), then try again.',
  'tool.sqlmapTimeout': 'sqlmap timed out (300 seconds) — narrow the target/parameters.',
  'tool.sqlmapFailed': 'sqlmap failed: {detail}',
  'update.nothingToDownload': 'No update available to download.',
  'update.nothingDownloaded': 'No update has been downloaded yet.',
  'executor.toolUnavailable': 'Tool {tool} is not available yet.',
  'executor.invalidArgs': 'Invalid tool arguments.',
  'executor.deniedByBoss': 'Boss declined — tool was not run.',
  'executor.failedNoMessage': 'Tool failed without a message.',
  'theme.notObject': 'Theme file is not a JSON object.',
  'theme.wrongApp': 'This is not a BountySwarm theme (app mismatch).',
  'theme.wrongKind': 'This is not a theme file (kind must be "theme").',
  'theme.unsupportedVersion': 'Unsupported theme file version: {version} (supported: {supported}).',
  'theme.invalidExportedAt': 'Theme file: invalid exportedAt.',
  'theme.invalidTheme': 'Theme file: unknown theme.',
  'theme.invalidAccent': 'Theme file: invalid accent.',
  'theme.invalidPanelThemes': 'Theme file: invalid panelThemes.',
  'theme.invalidHighContrast': 'Theme file: invalid highContrast (must be auto/on/off or true/false).',
  'theme.invalidFontSize': 'Theme file: invalid fontSize (must be small/medium/large/xlarge).',
  'theme.invalidJson': 'Theme file is not valid JSON.',
};

export const ERROR_STRINGS: Record<Language, Record<ErrorCode, string>> = { id: ID, en: EN };

/**
 * Pesan untuk satu kode dalam bahasa yang diminta. Kode tak dikenal →
 * kodenya sendiri (tidak pernah kosong). Params {action} yang nilainya
 * kunci aksi HackerOne diterjemahkan dulu lewat H1_ACTIONS.
 */
export function errorMessage(code: ErrorCode, lang: Language, params?: ErrorParams): string {
  const dict = ERROR_STRINGS[lang] ?? ERROR_STRINGS.id;
  const template: string = dict[code] ?? ERROR_STRINGS.id[code] ?? code;
  const resolved: ErrorParams | undefined = params
    ? Object.fromEntries(
        Object.entries(params).map(([k, v]) => [
          k,
          k === 'action' && typeof v === 'string' && v in H1_ACTIONS ? H1_ACTIONS[v][lang] ?? H1_ACTIONS[v].id : v,
        ]),
      )
    : undefined;
  return format(template, resolved);
}

/** Error berkode: pesan bawaannya teks Indonesia (fallback + kompatibilitas tes lama). */
export class CodedError extends Error {
  readonly code: ErrorCode;
  readonly params?: ErrorParams;

  constructor(code: ErrorCode, params?: ErrorParams) {
    super(errorMessage(code, 'id', params));
    this.name = 'CodedError';
    this.code = code;
    this.params = params;
  }
}

export function isCodedError(e: unknown): e is CodedError {
  return e instanceof CodedError;
}

/**
 * Terjemahan di batas IPC: CodedError → Error biasa dengan pesan dalam
 * bahasa aktif; error lain diteruskan apa adanya (pesan upstream
 * berbahasa Inggris, atau error internal yang tidak sampai ke UI).
 */
export function translateIpcError(e: unknown, lang: Language): unknown {
  if (e instanceof CodedError) return new Error(errorMessage(e.code, lang, e.params));
  return e;
}
