import { useEffect, useMemo, useRef, useState } from 'react';
import { SHORTCUTS, formatShortcutLabel, matchShortcut } from './shortcuts';
import type { AgentId, AgentStatus, ApiProvider, AppSettings, ApprovalRequest, FullScanResult, HackerOneReportsFile, OllamaStatus, PipelineStage, Plan, PlanStep, ProgramScope, ReportAttachment, ScanHistoryEntry, Schedule, ScopeFile, ScopeTool, StepScope, TemplatesStatus, ToolRunResult } from '../../electron/preload';
import { diffFindings } from '../history/scanHistory';
import { computeStats, SEVERITIES } from '../history/stats';
import { cyclePanelTheme, panelThemeLabel, resolvePanelTheme, panelLabel, type PanelId, type PanelTheme } from './panelThemes';
import { ACCENT_PRESETS, DEFAULT_ACCENT, isDefaultAccent, resolveAccent, type AccentChoice } from './accentColors';
import { FONT_SIZE_CHOICES, FONT_SIZE_LABEL_KEYS, resolveFontSize, type FontSizeChoice } from './fontSize';
import { HIGH_CONTRAST_CHOICES, HIGH_CONTRAST_LABEL_KEYS, resolveHighContrast, type HighContrastChoice } from './highContrast';
import { localeFor, t, type Language } from '../i18n/strings';
import { computeWeeklySummary, weeklySummaryMarkdown } from '../history/weeklySummary';
import { EMPTY_FILTERS, filterHistory, historyPrograms, isFiltering, type HistoryFilters } from '../history/searchHistory';
import { formatFindingCopy, type FindingContext, type FindingLike } from '../history/findingDetail';
import { formatUpdateStatus, type UpdateState } from '../updates/updateState';

const SCOPE_TOOLS: { id: ScopeTool; label: string }[] = [
  { id: 'nmap', label: 'nmap' },
  { id: 'nuclei', label: 'nuclei' },
  { id: 'sqlmap', label: 'sqlmap' },
];

/** Fase 22 — State laporan HackerOne (harus sama dengan H1_REPORT_STATES di electron/integrations/hackerone.ts). */
const H1_REPORT_STATES: string[] = ['new', 'triaged', 'needs-more-info', 'resolved', 'not-applicable', 'informative', 'duplicate', 'spam', 'unknown'];

const AGENTS: { id: AgentId; name: string; roleKey: string }[] = [  { id: 'planner', name: 'Planner', roleKey: 'agents.roleStrategist' },
  { id: 'executor', name: 'Executor', roleKey: 'agents.roleToolExecutor' },
  { id: 'analyst', name: 'Analyst', roleKey: 'agents.roleValidator' },
  { id: 'reporter', name: 'Reporter', roleKey: 'agents.roleReportWriter' },
];

/** Fase 24 — kunci kamus i18n untuk label hari (schedules.day0..day6). */
const DAY_KEYS = ['schedules.day0', 'schedules.day1', 'schedules.day2', 'schedules.day3', 'schedules.day4', 'schedules.day5', 'schedules.day6'];

const STATUS_LABEL_KEY: Record<AgentStatus, string> = {
  idle: 'status.idle',
  working: 'status.working',
  'waiting-approval': 'status.waitingApproval',
  done: 'status.done',
};

const PROVIDERS: { id: ApiProvider; label: string; hintKey: string }[] = [
  { id: 'gemini', label: 'Gemini', hintKey: 'providers.hintGemini' },
  { id: 'deepseek', label: 'DeepSeek', hintKey: 'providers.hintDeepseek' },
  { id: 'claude', label: 'Claude', hintKey: 'providers.hintClaude' },
];

export default function App() {
  const [command, setCommand] = useState('Pindai localhost untuk port terbuka');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planSource, setPlanSource] = useState<'llm' | 'template-fallback' | null>(null);
  const [planScope, setPlanScope] = useState<StepScope[]>([]);
  const [ollama, setOllama] = useState<OllamaStatus | null>(null);
  const [stepStatus, setStepStatus] = useState<Record<string, string>>({});
  const [stepResults, setStepResults] = useState<Record<string, ToolRunResult>>({});
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [runningStepId, setRunningStepId] = useState<string | null>(null);
  const [fullScan, setFullScan] = useState<FullScanResult | null>(null);
  const [pipelineStage, setPipelineStage] = useState<PipelineStage | null>(null);
  const [scanning, setScanning] = useState(false);
  const [reportDraft, setReportDraft] = useState('');
  const [reportMsg, setReportMsg] = useState('');
  const [h1Username, setH1Username] = useState('');
  const [h1Token, setH1Token] = useState('');
  const [h1Status, setH1Status] = useState<{ configured: boolean; username: string | null }>({ configured: false, username: null });
  const [h1Msg, setH1Msg] = useState('');
  const [teamHandle, setTeamHandle] = useState('');
  const [h1SubmitMsg, setH1SubmitMsg] = useState('');
  const [h1ReportUrl, setH1ReportUrl] = useState('');
  const [scopeDraft, setScopeDraft] = useState<ProgramScope[]>([]);
  const [scopeMsg, setScopeMsg] = useState('');
  const [tplStatus, setTplStatus] = useState<TemplatesStatus | null>(null);
  const [tplMsg, setTplMsg] = useState('');
  const [tplUpdating, setTplUpdating] = useState(false);
  const [attachments, setAttachments] = useState<ReportAttachment[]>([]);
  const [attachMsg, setAttachMsg] = useState('');
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);
  const [expandedScan, setExpandedScan] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareResult, setCompareResult] = useState<ReturnType<typeof diffFindings> | null>(null);
  const [settings, setSettings] = useState<AppSettings>({ notificationsEnabled: true, theme: 'system', focusMode: false, updatesEnabled: true, panelThemes: {}, language: 'id', accent: DEFAULT_ACCENT, highContrast: 'auto', fontSize: 'medium' });
  /** Fase 24 — bahasa UI: tr(kunci, params?) + locale untuk tanggal/angka. */
  const lang = settings.language;
  const tr = (key: string, params?: Record<string, string | number>) => t(lang, key, params);
  /** Fase 30 — apakah OS meminta kontras lebih (media query, live update). */
  const [osContrastMore, setOsContrastMore] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-contrast: more)').matches,
  );
  /** Fase 30 — status efektif kontras tinggi (pilihan + preferensi OS). */
  const hcActive = resolveHighContrast(settings.highContrast, osContrastMore);
  const hcStatusKey = hcActive
    ? settings.highContrast === 'auto'
      ? 'settings.highContrastStatusActiveAuto'
      : 'settings.highContrastStatusActiveOn'
    : 'settings.highContrastStatusOff';
  const locale = localeFor(lang);
  const [exportMsg, setExportMsg] = useState('');
  const [backupMsg, setBackupMsg] = useState('');
  /** Fase 27 — hasil ekspor/impor file tema. */
  const [themeMsg, setThemeMsg] = useState('');
  /** Fase 21 — info + hasil ekspor audit log. */
  const [auditInfo, setAuditInfo] = useState<{ lines: number; firstTs: string | null; lastTs: string | null; skipped: number } | null>(null);
  const [auditMsg, setAuditMsg] = useState('');
  /** Fase 22 — laporan HackerOne yang diimpor. */
  const [h1Reports, setH1Reports] = useState<HackerOneReportsFile | null>(null);
  const [h1ImportMsg, setH1ImportMsg] = useState('');
  const [h1Importing, setH1Importing] = useState(false);
  const [h1StateFilter, setH1StateFilter] = useState('all');
  const stats = useMemo(() => computeStats(history), [history]);
  const weekly = useMemo(() => computeWeeklySummary(history), [history]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [schedForm, setSchedForm] = useState<{ id: string | null; name: string; target: string; tools: ScopeTool[]; cadence: 'daily' | 'weekly'; timeOfDay: string; daysOfWeek: number[]; enabled: boolean }>({
    id: null, name: '', target: '', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00', daysOfWeek: [1], enabled: true,
  });
  const [schedMsg, setSchedMsg] = useState('');
  const [showHelp, setShowHelp] = useState(false);
  const commandInputRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [detailFinding, setDetailFinding] = useState<{ finding: FindingLike; context: FindingContext } | null>(null);
  const [copiedDetail, setCopiedDetail] = useState(false);
  /** Fase 20 — status pembaruan aplikasi (didorong main lewat event). */
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [historyFilters, setHistoryFilters] = useState<HistoryFilters>({ ...EMPTY_FILTERS });
  const filteredHistory = useMemo(() => filterHistory(history, historyFilters), [history, historyFilters]);
  const programOptions = useMemo(() => historyPrograms(history), [history]);
  const isMac = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Record<AgentId, AgentStatus>>({
    planner: 'idle',
    executor: 'idle',
    analyst: 'idle',
    reporter: 'idle',
  });
  const [configured, setConfigured] = useState<ApiProvider[]>([]);
  const [keyInputs, setKeyInputs] = useState<Partial<Record<ApiProvider, string>>>({});
  const [keyMsg, setKeyMsg] = useState('');

  useEffect(() => {
    window.bountyAPI.getAgentStatus().then(setStatus).catch(() => undefined);
    window.bountyAPI.getApiKeyStatus().then((s) => setConfigured(s.configured)).catch(() => undefined);
    window.bountyAPI.getHackerOneStatus().then(setH1Status).catch(() => undefined);
    window.bountyAPI.getScope().then((s) => setScopeDraft(s.programs)).catch(() => undefined);
    window.bountyAPI.getNucleiTemplatesStatus().then(setTplStatus).catch(() => undefined);
    window.bountyAPI.getScanHistory().then(setHistory).catch(() => undefined);
    window.bountyAPI.getSettings().then(setSettings).catch(() => undefined);
    window.bountyAPI.getSchedules().then(setSchedules).catch(() => undefined);
    window.bountyAPI.getUpdateState().then(setUpdateState).catch(() => undefined);
    window.bountyAPI.getAuditLogInfo().then(setAuditInfo).catch(() => undefined);
    window.bountyAPI.getHackerOneReports().then(setH1Reports).catch(() => undefined);
    refreshOllama();
    const offStatus = window.bountyAPI.onAgentStatus(setStatus);
    const offUpdate = window.bountyAPI.onUpdateStatus(setUpdateState);
    const offApproval = window.bountyAPI.onApprovalRequest((req) => {
      setApproval(req);
      setStepStatus((prev) => ({ ...prev, [req.stepId]: 'waiting-approval' }));
    });
    const offStage = window.bountyAPI.onPipelineStage(setPipelineStage);
    return () => {
      offStatus();
      offApproval();
      offStage();
      offUpdate();
    };
  }, []);

  /** Fase 30 — Ikuti perubahan prefers-contrast OS secara live (pola effect tema Fase 10). */
  useEffect(() => {
    const mq = window.matchMedia('(prefers-contrast: more)');
    const onChange = () => setOsContrastMore(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  /** Fase 10 — Terapkan tema (sistem = ikut preferensi OS, live update). */
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const effective = settings.theme === 'system' ? (mq.matches ? 'dark' : 'light') : settings.theme;
      document.documentElement.dataset.theme = effective;
      document.documentElement.lang = lang;
      // Fase 30 — Kontras tinggi tri-state: 'auto' mengikuti prefers-contrast OS.
      if (resolveHighContrast(settings.highContrast, osContrastMore)) {
        document.documentElement.dataset.contrast = 'high';
      } else {
        delete document.documentElement.dataset.contrast;
      }
      // Fase 26 — Warna aksen kustom via var CSS; default biru → hapus
      // property supaya fallback CSS yang berlaku.
      const accent = resolveAccent(settings.accent);
      if (isDefaultAccent(settings.accent)) {
        document.documentElement.style.removeProperty('--accent-custom');
        document.documentElement.style.removeProperty('--accent-custom-dark');
      } else {
        document.documentElement.style.setProperty('--accent-custom', accent.light);
        document.documentElement.style.setProperty('--accent-custom-dark', accent.dark);
      }
      // Fase 29 — Ukuran font aplikasi (basis rem; seluruh huruf ikut skala).
      document.documentElement.style.fontSize = `${resolveFontSize(settings.fontSize)}px`;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme, settings.accent, settings.highContrast, settings.fontSize, lang, osContrastMore]);

  /** Fase 13 — Pintasan keyboard (handler terbaru via ref, satu listener). */
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (e: KeyboardEvent) => {
    // Fase 19 — Esc menutup modal detail temuan dulu (paling atas).
    if (e.key === 'Escape' && detailFinding) {
      setDetailFinding(null);
      return;
    }
    if (e.key === 'Escape' && showHelp) {
      setShowHelp(false);
      return;
    }
    // Fase 16 — Esc keluar dari mode fokus.
    if (e.key === 'Escape' && settings.focusMode) {
      void toggleFocusMode();
      return;
    }
    // Saat modal persetujuan terbuka, semua pintasan dimatikan — keputusan
    // persetujuan tidak boleh dipicu dari keyboard.
    if (approval) return;
    const id = matchShortcut(e);
    if (!id) return;
    const target = e.target as HTMLElement | null;
    const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    // Saat mengetik, hanya kirim perintah (+ fokus kotak) yang diizinkan.
    if (typing && id !== 'send-command' && id !== 'focus-command') return;
    if (id === 'toggle-help') {
      e.preventDefault();
      setShowHelp((v) => !v);
    } else if (id === 'focus-command') {
      e.preventDefault();
      commandInputRef.current?.focus();
      commandInputRef.current?.select();
    } else if (id === 'focus-search') {
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    } else if (id === 'toggle-focus') {
      e.preventDefault();
      void toggleFocusMode();
    } else if (id === 'send-command') {
      e.preventDefault();
      void sendCommand();
    } else if (id === 'run-full-scan') {
      e.preventDefault();
      if (plan && !scanning) void runFullScan();
    } else if (id === 'export-markdown') {
      e.preventDefault();
      if (reportDraft.trim().length >= 50) void exportReport(reportDraft, reportTitleFrom(reportDraft), 'md');
    }
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function refreshOllama() {
    try {
      setOllama(await window.bountyAPI.getOllamaStatus());
    } catch {
      setOllama(null);
    }
  }

  async function sendCommand() {
    setError('');
    setBusy(true);
    try {
      const res = await window.bountyAPI.executeCommand(command);
      setPlan(res.plan);
      setPlanSource(res.source);
      setPlanScope(res.scope ?? []);
      setNote(res.note);
      setStepStatus(Object.fromEntries(res.plan.steps.map((s) => [s.id, 'idle'])));
      setStepResults({});
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.sendCommand'));
    } finally {
      setBusy(false);
    }
  }

  async function runStep(step: PlanStep) {
    if (step.tool === 'manual' || runningStepId) return;
    setError('');
    setRunningStepId(step.id);
    setStepStatus((prev) => ({ ...prev, [step.id]: 'running' }));
    try {
      const tool = `run_${step.tool}` as 'run_nmap' | 'run_nuclei' | 'run_sqlmap';
      const result = await window.bountyAPI.requestToolRun(step.id, tool, step.target);
      setStepResults((prev) => ({ ...prev, [step.id]: result }));
      setStepStatus((prev) => ({ ...prev, [step.id]: result.status }));
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.runTool'));
      setStepStatus((prev) => ({ ...prev, [step.id]: 'failed' }));
    } finally {
      setRunningStepId(null);
    }
  }

  async function answerApproval(approved: boolean) {
    if (!approval) return;
    const req = approval;
    setApproval(null);
    setStepStatus((prev) => ({ ...prev, [req.stepId]: 'running' }));
    try {
      await window.bountyAPI.resolveApproval(req.requestId, approved);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.answerApproval'));
    }
  }

  async function runFullScan() {
    if (!plan || scanning) return;
    setError('');
    setReportMsg('');
    setScanning(true);
    setPipelineStage({ stage: 'executor', detail: tr('dashboard.planStarting') });
    try {
      const res = await window.bountyAPI.runFullScan(plan);
      setFullScan(res);
      setReportDraft(res.report.markdown);
      window.bountyAPI.getScanHistory().then(setHistory).catch(() => undefined);
      const statuses: Record<string, string> = {};
      const results: Record<string, ToolRunResult> = {};
      for (const r of res.executorResults) {
        statuses[r.stepId] = r.status;
        results[r.stepId] = r;
      }
      setStepStatus((prev) => ({ ...prev, ...statuses }));
      setStepResults((prev) => ({ ...prev, ...results }));
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.fullScan'));
    } finally {
      setScanning(false);
    }
  }

  async function saveHackerOne() {
    const u = h1Username.trim();
    const t = h1Token.trim();
    if (u.length < 2 || t.length < 8) {
      setH1Msg(tr('h1.fillCreds'));
      return;
    }
    try {
      await window.bountyAPI.saveHackerOne(u, t);
      setH1Token('');
      setH1Status({ configured: true, username: u });
      setH1Msg(tr('h1.saved', { u }));
    } catch (e) {
      setH1Msg(e instanceof Error ? e.message : tr('error.saveH1'));
    }
  }

  /** Fase 6 — Scope program: kirim seluruh daftar ke main (divalidasi + disimpan ke scope.json). */
  async function saveScope() {
    try {
      const scope: ScopeFile = { programs: scopeDraft };
      await window.bountyAPI.saveScope(scope);
      setScopeMsg(tr('scope.saved', { n: scope.programs.length }));
    } catch (e) {
      setScopeMsg(e instanceof Error ? e.message : tr('error.saveScope'));
    }
  }

  function updateProgram(index: number, patch: Partial<ProgramScope>) {
    setScopeDraft((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }

  /** Fase 7 — Ekspor scope ke file JSON (dialog simpan sistem). */
  async function exportScope() {
    try {
      const res = await window.bountyAPI.exportScope();
      setScopeMsg(res.ok ? tr('scope.exported', { path: res.path ?? 'file' }) : tr('common.exportCancelled'));
    } catch (e) {
      setScopeMsg(e instanceof Error ? e.message : tr('error.exportScope'));
    }
  }

  /** Fase 7 — Impor scope dari file JSON (divalidasi penuh di main). */
  async function importScope() {
    try {
      const res = await window.bountyAPI.importScope();
      if (!res.ok) {
        setScopeMsg(tr('common.importCancelled'));
        return;
      }
      if (res.scope) setScopeDraft(res.scope.programs);
      setScopeMsg(tr('scope.imported', { n: res.scope?.programs.length ?? 0 }));
    } catch (e) {
      setScopeMsg(e instanceof Error ? e.message : tr('error.importScope'));
    }
  }

  /** Fase 7 — Unduh/perbarui template Nuclei resmi (bisa makan waktu menit). */
  async function updateTemplates() {
    if (tplUpdating) return;
    setTplUpdating(true);
    setTplMsg(tr('templates.downloading'));
    try {
      const res = await window.bountyAPI.updateNucleiTemplates();
      setTplStatus(res.status);
      setTplMsg(
        tr('templates.updated', {
          count: res.status.officialCount.toLocaleString(locale),
          version: res.status.officialVersion ? ` (${res.status.officialVersion})` : '',
        }),
      );
    } catch (e) {
      setTplMsg(e instanceof Error ? e.message : tr('error.updateTemplates'));
    } finally {
      setTplUpdating(false);
    }
  }

  async function submitHackerOne() {
    if (!fullScan) return;
    const handle = teamHandle.trim();
    if (!handle) {
      setH1SubmitMsg(tr('h1.fillHandle'));
      return;
    }
    const title = (reportDraft.split('\n').find((l) => l.startsWith('#')) ?? '# Laporan Bug Bounty').replace(/^#+\s*/, '').trim() || 'Laporan Bug Bounty';
    const order = ['critical', 'high', 'medium', 'low', 'info'];
    const top = fullScan.analysis.findings.map((f) => f.severity).sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
    const severity = top === 'info' ? 'none' : (top ?? 'medium');
    try {
      setH1SubmitMsg(tr('h1.sending'));
      const res = await window.bountyAPI.submitReportHackerOne(handle, title, reportDraft, severity, attachments.map((a) => a.path));
      setH1ReportUrl(res.url);
      const attachNote =
        attachments.length > 0
          ? res.attachmentsSkipped
            ? tr('h1.attachSkipped', { error: res.failedAttachments[0]?.error ?? 'report intent gagal' })
            : tr('h1.attachSent', {
                sent: res.attachmentIds.length,
                total: attachments.length,
                failed: res.failedAttachments.length > 0 ? tr('h1.attachFailedNames', { names: res.failedAttachments.map((f) => f.fileName).join(', ') }) : '',
              })
          : '';
      setH1SubmitMsg(tr('h1.sent', { id: res.reportId, note: attachNote }));
      if (res.attachmentIds.length > 0 || res.attachmentsSkipped) setAttachments([]);
    } catch (e) {
      setH1SubmitMsg(e instanceof Error ? e.message : tr('error.submitH1'));
    }
  }

  /** Fase 8 — Pilih lampiran lewat dialog sistem (maks 5, 10 MB/file). */
  async function pickAttachments() {
    try {
      const res = await window.bountyAPI.pickAttachments();
      if (!res.ok) return;
      const merged = [...attachments];
      for (const f of res.files) {
        if (!merged.some((a) => a.path === f.path)) merged.push(f);
      }
      setAttachments(merged.slice(0, 5));
      const skippedNote = res.skipped.length > 0 ? tr('attach.skipped', { items: res.skipped.map((s) => `${s.name} (${s.reason})`).join(', ') }) : '';
      setAttachMsg(res.files.length > 0 ? tr('attach.picked', { n: res.files.length, skipped: skippedNote }) : tr('attach.nonePicked', { skipped: skippedNote }));
    } catch (e) {
      setAttachMsg(e instanceof Error ? e.message : tr('error.pickAttachments'));
    }
  }

  /** Fase 8 — Hapus satu entri riwayat scan. */
  async function deleteScanEntry(id: string) {
    try {
      const res = await window.bountyAPI.deleteScan(id);
      setHistory(res.history);
      setCompareIds((prev) => prev.filter((x) => x !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.deleteScan'));
    }
  }

  /** Fase 8 — Bandingkan dua scan yang dicentang (berdasarkan judul temuan). */
  function runCompare() {
    const [aId, bId] = compareIds;
    const a = filteredHistory.find((h) => h.id === aId) ?? history.find((h) => h.id === aId);
    const b = filteredHistory.find((h) => h.id === bId) ?? history.find((h) => h.id === bId);
    if (!a || !b) return;
    const older = a.createdAt <= b.createdAt ? a : b;
    const newer = older === a ? b : a;
    setCompareResult(diffFindings(older.findings, newer.findings));
  }

  /** Fase 9 — Nyalakan/matikan notifikasi selesai scan. */
  async function toggleNotifications(enabled: boolean) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, notificationsEnabled: enabled });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 22 — Impor laporan Bos dari HackerOne (read-only). */
  async function importHackerOneReports() {
    setH1Importing(true);
    try {
      const res = await window.bountyAPI.importHackerOneReports();
      setH1Reports({ importedAt: res.importedAt, reports: res.reports });
      setH1ImportMsg(tr('h1.imported', { n: res.reports.length }));
    } catch (e) {
      setH1ImportMsg(e instanceof Error ? e.message : tr('error.importH1'));
    } finally {
      setH1Importing(false);
    }
  }

  /** Fase 21 — Ekspor audit log (JSONL atau CSV). */
  async function exportAuditLog(format: 'jsonl' | 'csv') {
    try {
      setAuditMsg(tr('audit.exporting'));
      const res = await window.bountyAPI.exportAuditLog(format);
      if (!res.ok) {
        setAuditMsg(tr('common.exportCancelled'));
        return;
      }
      const skipped = res.skipped && res.skipped > 0 ? tr('audit.skippedLines', { n: res.skipped }) : '';
      setAuditMsg(tr('audit.exported', { path: res.path ?? 'file', lines: res.lines ?? 0, format: format.toUpperCase(), skipped }));
      window.bountyAPI.getAuditLogInfo().then(setAuditInfo).catch(() => undefined);
    } catch (e) {
      setAuditMsg(e instanceof Error ? e.message : tr('error.exportAudit'));
    }
  }

  /** Fase 20 — Aktif/nonaktifkan pemeriksaan pembaruan saat aplikasi dibuka. */
  async function toggleUpdates(enabled: boolean) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, updatesEnabled: enabled });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 20 — Periksa / unduh / pasang pembaruan (pemasangan = restart aplikasi). */
  async function checkForUpdates() {
    try {
      setUpdateState(await window.bountyAPI.checkForUpdates());
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.checkUpdates'));
    }
  }
  async function downloadUpdate() {
    try {
      setUpdateState(await window.bountyAPI.downloadUpdate());
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.downloadUpdate'));
    }
  }
  async function installUpdate() {
    try {
      await window.bountyAPI.installUpdate();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.installUpdate'));
    }
  }

  /** Fase 16 — Mode fokus: sembunyikan/tampilkan panel sekunder (tersimpan di settings). */
  async function toggleFocusMode() {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, focusMode: !settings.focusMode });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 10 — Ganti tema tampilan (sistem/gelap/terang). */
  async function changeTheme(theme: AppSettings['theme']) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, theme });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 24 — Ganti bahasa UI (Indonesia/Inggris), tersimpan di pengaturan. */
  async function changeLanguage(language: Language) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, language });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 26 — Ganti warna aksen (preset atau hex kustom), tersimpan di pengaturan. */
  async function changeAccent(accent: AccentChoice) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, accent });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 30 — Ganti mode kontras tinggi (otomatis/nyala/mati), tersimpan di pengaturan. */
  async function changeHighContrast(highContrast: HighContrastChoice) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, highContrast });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 29 — Ganti ukuran font aplikasi (kecil/sedang/besar/sangat besar), tersimpan di pengaturan. */
  async function changeFontSize(fontSize: FontSizeChoice) {
    try {
      const res = await window.bountyAPI.saveSettings({ ...settings, fontSize });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.saveSettings'));
    }
  }

  /** Fase 23 — Putar tema satu panel (ikut tema → gelap → terang), tersimpan di pengaturan. */
  async function cyclePanelThemeSetting(panelId: PanelId) {
    const current = (settings.panelThemes[panelId] ?? 'inherit') as PanelTheme;
    try {
      const res = await window.bountyAPI.saveSettings({
        ...settings,
        panelThemes: { ...settings.panelThemes, [panelId]: cyclePanelTheme(current) },
      });
      setSettings(res.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('error.savePanelTheme'));
    }
  }

  /** Tombol tema di header tiap kartu. */
  function panelThemeButton(panelId: PanelId) {
    const current = (settings.panelThemes[panelId] ?? 'inherit') as PanelTheme;
    return (
      <button
        className="ghost small panel-theme"
        title={tr('panel.buttonTitle', { panel: panelLabel(panelId, lang), theme: panelThemeLabel(current, lang) })}
        onClick={() => void cyclePanelThemeSetting(panelId)}
      >
        Tema: {panelThemeLabel(current, lang)}
      </button>
    );
  }

  /** Fase 9 — Ekspor draf laporan (saat ini atau dari riwayat) ke md/pdf. */
  async function exportReport(markdown: string, title: string, format: 'md' | 'pdf') {
    if (markdown.trim().length < 50) {
      setExportMsg(tr('report.tooShort'));
      return;
    }
    try {
      setExportMsg(tr('report.exporting', { format: format === 'pdf' ? 'PDF' : 'Markdown' }));
      const res = await window.bountyAPI.exportReport({ markdown, title, format });
      setExportMsg(res.ok ? tr('report.exported', { path: res.path ?? 'file' }) : tr('common.exportCancelled'));
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : tr('error.exportReport'));
    }
  }

  /** Fase 18 — Cadangkan semua data ke satu file JSON. */
  async function exportBackup() {
    try {
      setBackupMsg(tr('backup.backingUp'));
      const res = await window.bountyAPI.exportBackup();
      if (!res.ok) {
        setBackupMsg(tr('common.backupCancelled'));
        return;
      }
      const c = res.counts;
      const warn = res.warnings && res.warnings.length > 0 ? tr('backup.warn', { warnings: res.warnings.join(' ') }) : '';
      setBackupMsg(tr('backup.saved', { path: res.path ?? 'file', scans: c?.scans ?? 0, schedules: c?.schedules ?? 0, programs: c?.programs ?? 0, auditLines: c?.auditLines ?? 0, warn }));
    } catch (e) {
      setBackupMsg(e instanceof Error ? e.message : tr('error.exportBackup'));
    }
  }

  /** Fase 18 — Pulihkan data dari file cadangan, lalu muat ulang semua panel. */
  async function importBackup() {
    try {
      setBackupMsg(tr('backup.selecting'));
      const res = await window.bountyAPI.importBackup();
      if (!res.ok) {
        setBackupMsg(res.cancelled ? tr('common.restoreCancelled') : tr('backup.restoreFailed', { errors: (res.errors ?? [tr('common.unknown')]).join(' ') }));
        return;
      }
      const r = res.restored;
      window.bountyAPI.getScope().then((s) => setScopeDraft(s.programs)).catch(() => undefined);
      window.bountyAPI.getScanHistory().then(setHistory).catch(() => undefined);
      window.bountyAPI.getSettings().then(setSettings).catch(() => undefined);
      window.bountyAPI.getSchedules().then(setSchedules).catch(() => undefined);
      setBackupMsg(tr('backup.restored', { scans: r?.scans ?? 0, schedules: r?.schedules ?? 0, programs: r?.programs ?? 0, auditAppended: r?.auditAppended ?? 0 }));
    } catch (e) {
      setBackupMsg(e instanceof Error ? e.message : tr('error.importBackup'));
    }
  }

  /** Fase 27 — Ekspor tema aktif (tema global + aksen + tema per-panel) ke file JSON. */
  async function exportTheme() {
    try {
      setThemeMsg(tr('settings.themeFileExporting'));
      const res = await window.bountyAPI.exportTheme();
      if (!res.ok) {
        setThemeMsg(tr('common.exportCancelled'));
        return;
      }
      setThemeMsg(tr('settings.themeFileExported', { path: res.path ?? 'file' }));
    } catch (e) {
      setThemeMsg(e instanceof Error ? e.message : tr('error.exportTheme'));
    }
  }

  /** Fase 27 — Impor file tema; bila ok, tema langsung diterapkan (tanpa restart). */
  async function importTheme() {
    try {
      setThemeMsg(tr('settings.themeFileSelecting'));
      const res = await window.bountyAPI.importTheme();
      if (!res.ok) {
        setThemeMsg(res.cancelled ? tr('common.importCancelled') : tr('settings.themeFileImportFailed', { errors: (res.errors ?? [tr('common.unknown')]).join(' ') }));
        return;
      }
      if (res.settings) setSettings(res.settings);
      setThemeMsg(tr('settings.themeFileImported', { path: res.path ?? 'file' }));
    } catch (e) {
      setThemeMsg(e instanceof Error ? e.message : tr('error.importTheme'));
    }
  }

  /** Fase 19 — Buka modal detail satu temuan. */
  function openFindingDetail(finding: FindingLike, context: FindingContext) {
    setCopiedDetail(false);
    setDetailFinding({ finding, context });
  }

  /** Fase 19 — Salin isi temuan (judul + bukti + reproduksi + rekomendasi) ke clipboard. */
  async function copyDetailEvidence() {
    if (!detailFinding) return;
    try {
      await navigator.clipboard.writeText(formatFindingCopy(detailFinding.finding, detailFinding.context, lang));
      setCopiedDetail(true);
      window.setTimeout(() => setCopiedDetail(false), 2000);
    } catch {
      setCopiedDetail(false);
      setError(tr('error.copyDetail'));
    }
  }

  /** Fase 14 — Ekspor riwayat scan ke CSV (hasil pencarian bila ada filter, Fase 15). */
  async function exportHistoryCsv() {
    try {
      setExportMsg(tr('history.exporting'));
      const ids = isFiltering(historyFilters) ? filteredHistory.map((h) => h.id) : undefined;
      const res = await window.bountyAPI.exportHistoryCsv(ids);
      setExportMsg(res.ok ? tr('history.exported', { n: res.scans ?? 0, path: res.path ?? 'file' }) : tr('common.exportCancelled'));
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : tr('error.exportHistory'));
    }
  }

  function reportTitleFrom(markdown: string): string {
    return (markdown.split('\n').find((l) => l.startsWith('#')) ?? '# Laporan Bug Bounty').replace(/^#+\s*/, '').trim() || 'Laporan Bug Bounty';
  }

  /** Fase 11 — Simpan jadwal baru / perubahan jadwal. */
  async function saveSchedule() {
    try {
      const payload: Schedule = {
        id: schedForm.id ?? '',
        name: schedForm.name.trim(),
        target: schedForm.target.trim(),
        tools: schedForm.tools,
        cadence: schedForm.cadence,
        timeOfDay: schedForm.timeOfDay,
        daysOfWeek: schedForm.daysOfWeek,
        enabled: schedForm.enabled,
        createdAt: Date.now(),
        lastRunAt: null,
        nextRunAt: 0,
      };
      const res = await window.bountyAPI.saveSchedule(payload);
      setSchedules(res.schedules);
      setSchedMsg(tr('schedule.saved', { name: payload.name }));
      setSchedForm({ id: null, name: '', target: '', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00', daysOfWeek: [1], enabled: true });
    } catch (e) {
      setSchedMsg(e instanceof Error ? e.message : tr('error.saveSchedule'));
    }
  }

  function editSchedule(s: Schedule) {
    setSchedForm({ id: s.id, name: s.name, target: s.target, tools: s.tools, cadence: s.cadence, timeOfDay: s.timeOfDay, daysOfWeek: s.daysOfWeek, enabled: s.enabled });
    setSchedMsg(tr('schedule.editing', { name: s.name }));
  }

  async function deleteSchedule(id: string) {
    try {
      const res = await window.bountyAPI.deleteSchedule(id);
      setSchedules(res.schedules);
      setSchedMsg(tr('schedule.deleted'));
    } catch (e) {
      setSchedMsg(e instanceof Error ? e.message : tr('error.deleteSchedule'));
    }
  }

  async function toggleSchedule(s: Schedule) {
    try {
      const res = await window.bountyAPI.saveSchedule({ ...s, enabled: !s.enabled });
      setSchedules(res.schedules);
      setSchedMsg(tr('schedule.toggled', { name: s.name, state: s.enabled ? tr('schedule.disabled') : tr('schedule.enabled') }));
    } catch (e) {
      setSchedMsg(e instanceof Error ? e.message : tr('error.toggleSchedule'));
    }
  }

  async function runScheduleNow(s: Schedule) {
    try {
      setSchedMsg(tr('schedule.running', { name: s.name }));
      const result = await window.bountyAPI.runScheduleNow(s.id);
      setFullScan(result);
      setReportDraft(result.report.markdown);
      setSchedMsg(tr('schedule.finished', { name: s.name, n: result.analysis.findings.length }));
      window.bountyAPI.getScanHistory().then(setHistory).catch(() => undefined);
      window.bountyAPI.getSchedules().then(setSchedules).catch(() => undefined);
    } catch (e) {
      setSchedMsg(e instanceof Error ? e.message : tr('error.runSchedule'));
    }
  }

  async function submitReport() {
    if (reportDraft.trim().length < 50) {
      setReportMsg(tr('report.draftTooShort'));
      return;
    }
    try {
      const res = await window.bountyAPI.submitReport(reportDraft);
      setReportMsg(res.simulated ? tr('report.sentSimulated') : tr('report.sent'));
    } catch (e) {
      setReportMsg(e instanceof Error ? e.message : tr('error.submitReport'));
    }
  }

  async function saveKey(provider: ApiProvider) {
    const value = (keyInputs[provider] ?? '').trim();
    if (value.length < 8) {
      setKeyMsg(tr('key.tooShort'));
      return;
    }
    try {
      await window.bountyAPI.saveApiKey(provider, value);
      setKeyInputs((prev) => ({ ...prev, [provider]: '' }));
      setConfigured((prev) => (prev.includes(provider) ? prev : [...prev, provider]));
      setKeyMsg(tr('key.saved', { provider }));
    } catch (e) {
      setKeyMsg(e instanceof Error ? e.message : tr('error.saveKey'));
    }
  }

  return (
    <div className="app">
      <header>
        <div>
          <h1>BountySwarm</h1>
          <p className="sub">{tr('app.subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="theme-picker" role="group" aria-label={tr('header.language')}>
            {(['id', 'en'] as const).map((l) => (
              <button key={l} className="ghost small" aria-pressed={lang === l} disabled={lang === l} onClick={() => void changeLanguage(l)}>
                {l.toUpperCase()}
              </button>
            ))}
          </span>
          <button className="ghost small" onClick={() => void toggleFocusMode()} title={tr('header.focusTitle')}>
            {settings.focusMode ? tr('header.focusExit') : tr('header.focusEnter')}
          </button>
          <button className="ghost small" onClick={() => setShowHelp(true)} title={tr('header.shortcutsTitle')}>{tr('header.shortcutsBtn')}</button>
          <span className="badge">{tr('header.localBadge')}</span>
        </div>
      </header>

      {settings.focusMode && (
        <div className="safety">
          <strong>{tr('focus.title')}</strong> — {tr('focus.body1')}{' '}
          <strong>Esc</strong> {tr('focus.or')} <strong>Ctrl/⌘+Shift+F</strong> {tr('focus.body2')}
        </div>
      )}

      <div className="safety">
        {tr('safety.tools')} <strong>run_nmap</strong>, <strong>run_nuclei</strong>, {tr('common.and')} <strong>run_sqlmap</strong> {tr('safety.activeSuffix')}{' '}
        <strong>{tr('common.approve')}</strong> {tr('safety.approveInDialog')}{' '}
        <strong>{tr('safety.scopeProgram')}</strong> {tr('safety.scopeSuffix')}
      </div>

      <main>
        <section className="card command" data-theme={resolvePanelTheme(settings.panelThemes, 'dashboard') ?? undefined}>
          <div className="card-head"><h2>{tr('dashboard.title')}</h2>{panelThemeButton('dashboard')}</div>
          <p className="hint">
            Planner:{' '}
            {ollama === null ? (
              tr('dashboard.checkingOllama')
            ) : ollama.available ? (
              <span className="configured">● {tr('dashboard.ollamaConnected', { model: ollama.model })}
                {ollama.models.length > 0 ? ` (${tr('dashboard.modelsInstalled')}: ${ollama.models.join(', ')})` : ` (${tr('dashboard.noModels')})`}
              </span>
            ) : (
              <span className="error">○ {tr('dashboard.ollamaDown', { model: ollama.model })}</span>
            )}{' '}
            <button className="ghost small" onClick={() => void refreshOllama()}>{tr('common.checkAgain')}</button>
          </p>
          <textarea
            ref={commandInputRef}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            rows={4}
            placeholder={tr('dashboard.commandPlaceholder')}
          />
          <button onClick={sendCommand} disabled={busy || command.trim().length < 3}>
            {busy ? tr('dashboard.planning') : tr('dashboard.sendToPlanner')}
          </button>
          <p className="hint">{tr('dashboard.hintShortcuts', { mod: isMac ? '⌘' : 'Ctrl' })}</p>
          {error && <p className="error">{error}</p>}
          {plan && (
            <div className="plan">
              <h3>
                {tr('dashboard.planTitle', { target: plan.target })}{' '}
                {planSource === 'llm' ? (
                  <span className="configured">{tr('dashboard.madeByOllama')}</span>
                ) : (
                  <span className="approval">{tr('dashboard.localTemplate')}</span>
                )}
              </h3>
              <ol className="steps">
                {plan.steps.map((s) => {
                  const st = stepStatus[s.id] ?? 'idle';
                  const result = stepResults[s.id];
                  const sc = planScope.find((x) => x.stepId === s.id);
                  const outOfScope = sc !== undefined && !sc.allowed;
                  return (
                    <li key={s.id}>
                      <div className="step-row">
                        <span>
                          <strong>{s.title}</strong> <span className="tool">[{s.tool}]</span>{' '}
                          {s.requiresApproval && <span className="approval">{tr('dashboard.needsApproval')}</span>}{' '}
                          {s.tool === 'nuclei' && s.templates && <span className="tool">{tr('dashboard.templateLabel', { templates: s.templates })}</span>}{' '}
                          {sc !== undefined && sc.kind === 'local' && <span className="configured">{tr('dashboard.localAlways')}</span>}{' '}
                          {sc !== undefined && sc.kind === 'program' && <span className="configured">{tr('dashboard.scopeProgram', { program: sc.program ?? '' })}</span>}{' '}
                          {outOfScope && <span className="error">{tr('dashboard.outOfScope')}</span>}{' '}
                          <span className={`status ${st}`}>{st === 'idle' ? tr('dashboard.stepReady') : st === 'waiting-approval' ? tr('dashboard.stepWaiting') : st === 'running' ? tr('dashboard.stepRunning') : st}</span>
                        </span>
                        {s.tool !== 'manual' && (
                          <button className="small" disabled={!!runningStepId || !!approval || st === 'done' || outOfScope} onClick={() => void runStep(s)}>
                            {tr('dashboard.runStep')}
                          </button>
                        )}
                      </div>
                      {s.tool === 'nmap' && result && result.status === 'done' && (
                        <div className="result">
                          {result.openPorts && result.openPorts.length > 0 ? (
                            <span>{tr('dashboard.openPorts', { n: result.openPorts.length, ports: result.openPorts.map((p) => `${p.port}/${p.protocol} ${p.service}`).join(', ') })}</span>
                          ) : (
                            <span>{tr('dashboard.noOpenPorts', { target: s.target })}</span>
                          )}
                          {result.rawOutput && (
                            <details>
                              <summary>{tr('dashboard.rawNmap')}</summary>
                              <pre>{result.rawOutput}</pre>
                            </details>
                          )}
                        </div>
                      )}
                      {s.tool === 'nuclei' && result && result.status === 'done' && (
                        <div className="result">
                          {result.nucleiFindings && result.nucleiFindings.length > 0 ? (
                            <span>{tr('dashboard.nucleiMatched', { n: result.nucleiFindings.length, items: result.nucleiFindings.map((f) => `${f.templateId} [${f.severity}]`).join(', ') })}</span>
                          ) : (
                            <span>{tr('dashboard.noNucleiMatch', { target: s.target })}</span>
                          )}
                          {result.rawOutput && (
                            <details>
                              <summary>{tr('dashboard.rawNuclei')}</summary>
                              <pre>{result.rawOutput}</pre>
                            </details>
                          )}
                        </div>
                      )}
                      {s.tool === 'sqlmap' && result && result.status === 'done' && result.sqlmapResult && (
                        <div className="result">
                          {result.sqlmapResult.vulnerable ? (
                            <span className="error">{tr('dashboard.sqliDetected', { items: result.sqlmapResult.findings.map((f) => `${f.parameter} — ${f.type}`).join(', ') })}</span>
                          ) : (
                            <span>{tr('dashboard.noSqli', { target: s.target })}</span>
                          )}
                          {result.rawOutput && (
                            <details>
                              <summary>{tr('dashboard.rawSqlmap')}</summary>
                              <pre>{result.rawOutput}</pre>
                            </details>
                          )}
                        </div>
                      )}
                      {result && result.status !== 'done' && result.error && (
                        <p className="error">{result.error}</p>
                      )}
                    </li>
                  );
                })}
              </ol>
              <p className="note">{note}</p>
              <div className="actions">
                <button onClick={() => void runFullScan()} disabled={scanning || !!approval}>
                  {scanning ? tr('dashboard.fullScanRunning') : tr('dashboard.runFullScan')}
                </button>
              </div>
              {pipelineStage && scanning && (
                <p className="note">{tr('dashboard.stage')} <strong>{pipelineStage.stage}</strong> — {pipelineStage.detail}</p>
              )}
            </div>
          )}
        </section>

        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'team') ?? undefined}>
          <div className="card-head"><h2>{tr('team.title')}</h2>{panelThemeButton('team')}</div>
          <ul className="agents">
            {AGENTS.map((a) => (
              <li key={a.id}>
                <span><strong>{a.name}</strong> <span className="role">{tr(a.roleKey)}</span></span>
                <span className={`status ${status[a.id]}`}>{tr(STATUS_LABEL_KEY[status[a.id]])}</span>
              </li>
            ))}
          </ul>

          <h2 className="mt">{tr('inbox.title')}</h2>
          {!fullScan && <p className="empty">{tr('inbox.empty')}</p>}
          {fullScan && (
            <div>
              <h3>{tr('inbox.verifiedFindings', { n: fullScan.analysis.findings.length, source: fullScan.analysis.source === 'llm' ? tr('inbox.byAnalystLlm') : tr('inbox.localAnalysis') })}</h3>
              {fullScan.analysis.findings.length === 0 && <p className="empty">{tr('inbox.noFindings')}</p>}
              <ul className="findings">
                {fullScan.analysis.findings.map((f, i) => (
                  <li key={i}>
                    <span className={`severity ${f.severity}`}>{f.severity}</span>{' '}
                    <strong>{f.title}</strong>
                    <span className="hint"> — confidence {f.confidence}</span>{' '}
                    <button
                      className="ghost small"
                      onClick={() =>
                        openFindingDetail(f, {
                          target: fullScan.target,
                          source: fullScan.analysis.source,
                          tools: (plan?.steps ?? []).map((s) => s.tool),
                        })
                      }
                    >
                      {tr('inbox.viewFinding')}
                    </button>
                    <p className="hint">{f.evidence}</p>
                  </li>
                ))}
              </ul>
              {fullScan.analysis.discarded.length > 0 && (
                <p className="hint">{tr('inbox.discarded', { items: fullScan.analysis.discarded.map((d) => d.title).join(', ') })}</p>
              )}
              <h3 className="mt">{tr('inbox.draftReport', { source: fullScan.report.source === 'llm' ? tr('inbox.reporterLlm') : tr('inbox.localTemplate') })}</h3>
              <textarea value={reportDraft} onChange={(e) => setReportDraft(e.target.value)} rows={12} />
              <div className="actions">
                <button onClick={() => void submitReport()}>{tr('inbox.approveSend')}</button>
                <button className="ghost" onClick={() => void exportReport(reportDraft, reportTitleFrom(reportDraft), 'md')}>{tr('common.exportMd')}</button>
                <button className="ghost" onClick={() => void exportReport(reportDraft, reportTitleFrom(reportDraft), 'pdf')}>{tr('common.exportPdf')}</button>
              </div>
              {reportMsg && <p className="note">{reportMsg}</p>}
              {exportMsg && <p className="note">{exportMsg}</p>}
              <h3 className="mt">{tr('inbox.sendToH1')}</h3>
              <p className="hint">{tr('inbox.sendToH1Hint')}</p>
              <h4>{tr('inbox.attachments')}</h4>
              <p className="hint">{tr('inbox.attachmentsHint', { ref: '{F<id>}' })}</p>
              <div className="actions">
                <button className="ghost" onClick={() => void pickAttachments()}>{tr('inbox.addAttachment')}</button>
              </div>
              {attachments.length > 0 && (
                <ul className="findings">
                  {attachments.map((a) => (
                    <li key={a.path}>
                      <strong>{a.name}</strong>
                      <span className="hint"> — {(a.size / 1024).toFixed(1)} KB</span>
                      {' '}
                      <button className="ghost" onClick={() => setAttachments((prev) => prev.filter((x) => x.path !== a.path))}>{tr('common.delete')}</button>
                    </li>
                  ))}
                </ul>
              )}
              {attachMsg && <p className="note">{attachMsg}</p>}
              <div className="row">
                <input
                  type="text"
                  placeholder={tr('inbox.teamHandlePlaceholder')}
                  value={teamHandle}
                  onChange={(e) => setTeamHandle(e.target.value)}
                />
                <button onClick={() => void submitHackerOne()} disabled={!h1Status.configured}>
                  {h1Status.configured ? tr('inbox.sendToH1') : tr('inbox.sendNeedsCreds')}
                </button>
              </div>
              {h1SubmitMsg && <p className="note">{h1SubmitMsg}</p>}
              {h1ReportUrl && <p className="note">{tr('inbox.reportLabel')} <a href={h1ReportUrl} target="_blank" rel="noreferrer">{h1ReportUrl}</a></p>}
            </div>
          )}
        </section>

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'history') ?? undefined}>
          <div className="card-head"><h2>{tr('history.title')}</h2>{panelThemeButton('history')}</div>
          <p className="hint">{tr('history.hint')}</p>
          {history.length === 0 && <p className="empty">{tr('history.empty')}</p>}
          {history.length > 0 && (
            <div>
              <div className="provider">
                <input
                  ref={searchInputRef}
                  value={historyFilters.query}
                  onChange={(e) => setHistoryFilters((f) => ({ ...f, query: e.target.value }))}
                  placeholder={tr('history.searchPlaceholder')}
                />
              </div>
              <div className="row">
                <select
                  value={historyFilters.severity}
                  onChange={(e) => setHistoryFilters((f) => ({ ...f, severity: e.target.value as HistoryFilters['severity'] }))}
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 8, padding: 10, font: 'inherit' }}
                >
                  <option value="all">{tr('history.allSeverities')}</option>
                  {SEVERITIES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={historyFilters.program}
                  onChange={(e) => setHistoryFilters((f) => ({ ...f, program: e.target.value }))}
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 8, padding: 10, font: 'inherit' }}
                >
                  <option value="all">{tr('history.allPrograms')}</option>
                  {programOptions.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
                <label className="provider" style={{ marginBottom: 0 }}>
                  <input
                    type="checkbox"
                    checked={historyFilters.scheduledOnly}
                    onChange={(e) => setHistoryFilters((f) => ({ ...f, scheduledOnly: e.target.checked }))}
                  />{' '}
                  {tr('history.scheduledOnly')}
                </label>
                {isFiltering(historyFilters) && (
                  <button className="ghost small" onClick={() => setHistoryFilters({ ...EMPTY_FILTERS })}>{tr('history.clearFilters')}</button>
                )}
              </div>
              <p className="hint">
                {isFiltering(historyFilters)
                  ? tr('history.showing', { shown: filteredHistory.length, total: history.length })
                  : tr('history.count', { total: history.length, n: history.length })}
              </p>
              <div className="actions">
                <button onClick={() => runCompare()} disabled={compareIds.length !== 2}>{tr('history.compare')}</button>
                <button className="ghost" onClick={() => { setCompareIds([]); setCompareResult(null); }}>{tr('history.clearSelection')}</button>
                <button className="ghost" onClick={() => void exportHistoryCsv()}>{isFiltering(historyFilters) ? tr('history.exportFiltered') : tr('history.exportAll')}</button>
              </div>
              {exportMsg && <p className="note">{exportMsg}</p>}
              {compareResult && (
                <div>
                  <h3 className="mt">{tr('history.compareTitle')}</h3>
                  <p className="hint">{tr('history.compareCounts', { added: compareResult.added.length, removed: compareResult.removed.length, unchanged: compareResult.unchanged.length })}</p>
                  {compareResult.added.length > 0 && (
                    <div>
                      <h4>{tr('history.added')}</h4>
                      <ul className="findings">{compareResult.added.map((f, i) => (<li key={i}><span className={`severity ${f.severity}`}>{f.severity}</span>{' '}<strong>{f.title}</strong></li>))}</ul>
                    </div>
                  )}
                  {compareResult.removed.length > 0 && (
                    <div>
                      <h4>{tr('history.removed')}</h4>
                      <ul className="findings">{compareResult.removed.map((f, i) => (<li key={i}><span className={`severity ${f.severity}`}>{f.severity}</span>{' '}<strong>{f.title}</strong></li>))}</ul>
                    </div>
                  )}
                  {compareResult.unchanged.length > 0 && (
                    <div>
                      <h4>{tr('history.unchanged')}</h4>
                      <ul className="findings">{compareResult.unchanged.map((f, i) => (<li key={i}><span className={`severity ${f.severity}`}>{f.severity}</span>{' '}<strong>{f.title}</strong></li>))}</ul>
                    </div>
                  )}
                </div>
              )}
              {filteredHistory.length === 0 && <p className="empty">{tr('history.noMatch')}</p>}
              <ul className="findings">
                {filteredHistory.map((h) => (
                  <li key={h.id}>
                    <input
                      type="checkbox"
                      checked={compareIds.includes(h.id)}
                      onChange={(e) => {
                        setCompareIds((prev) => e.target.checked ? [...prev, h.id].slice(-2) : prev.filter((x) => x !== h.id));
                        setCompareResult(null);
                      }}
                    />{' '}
                    <strong>{new Date(h.createdAt).toLocaleString(locale)}</strong>
                    <span className="hint"> — {h.target}{h.program ? tr('history.program', { program: h.program }) : tr('history.local')}{h.scheduleId ? tr('history.scheduled') : ''}{tr('history.findingsCount', { n: h.findings.length, source: h.source })}</span>
                    {' '}
                    <button className="ghost" onClick={() => setExpandedScan((prev) => (prev === h.id ? null : h.id))}>
                      {expandedScan === h.id ? tr('history.close') : tr('history.detail')}
                    </button>
                    {' '}
                    <button className="ghost" onClick={() => void deleteScanEntry(h.id)}>{tr('common.delete')}</button>
                    {expandedScan === h.id && (
                      <div>
                        <p className="hint">{tr('history.steps', { steps: h.steps.map((s) => `${s.tool} (${s.status})`).join(', ') || '—' })}</p>
                        {h.findings.length === 0 && <p className="empty">{tr('history.noVerified')}</p>}
                        <ul className="findings">
                          {h.findings.map((f, i) => (
                            <li key={i}>
                              <span className={`severity ${f.severity}`}>{f.severity}</span>{' '}
                              <strong>{f.title}</strong>
                              <span className="hint"> — confidence {f.confidence}</span>{' '}
                              <button
                                className="ghost small"
                                onClick={() =>
                                  openFindingDetail(f, {
                                    target: h.target,
                                    program: h.program,
                                    scannedAt: h.createdAt,
                                    source: h.source,
                                    scheduled: !!h.scheduleId,
                                    tools: h.steps.map((s) => s.tool),
                                  })
                                }
                              >
                                {tr('inbox.viewFinding')}
                              </button>
                            </li>
                          ))}
                        </ul>
                        {h.discarded.length > 0 && (
                          <p className="hint">{tr('history.discarded', { items: h.discarded.map((d) => d.title).join(', ') })}</p>
                        )}
                        <details>
                          <summary>{tr('history.draftThen')}</summary>
                          <div className="actions">
                            <button className="ghost" onClick={() => void exportReport(h.reportMarkdown, reportTitleFrom(h.reportMarkdown), 'md')}>{tr('common.exportMd')}</button>
                            <button className="ghost" onClick={() => void exportReport(h.reportMarkdown, reportTitleFrom(h.reportMarkdown), 'pdf')}>{tr('common.exportPdf')}</button>
                          </div>
                          <pre className="raw">{h.reportMarkdown}</pre>
                        </details>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
        )}

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'hackerone') ?? undefined}>
          <div className="card-head"><h2>{tr('hackerone.title')}</h2>{panelThemeButton('hackerone')}</div>
          <p className="hint">
            {tr('hackerone.hint')}
          </p>
          <div className="actions">
            <button onClick={() => void importHackerOneReports()} disabled={!h1Status.configured || h1Importing}>
              {h1Importing ? tr('hackerone.importing') : tr('hackerone.import')}
            </button>
            {!h1Status.configured && <span className="hint">{tr('hackerone.saveCredsFirst')}</span>}
          </div>
          {h1ImportMsg && <p className="note">{h1ImportMsg}</p>}
          {h1Reports && (
            <div>
              <p className="hint">
                {tr('hackerone.count', { n: h1Reports.reports.length })}
                {h1Reports.importedAt ? tr('hackerone.lastImported', { date: new Date(h1Reports.importedAt).toLocaleString(locale) }) : tr('hackerone.neverImported')}
              </p>
              {h1Reports.reports.length > 0 && (
                <label className="provider">
                  {tr('hackerone.filterState')}{' '}
                  <select value={h1StateFilter} onChange={(e) => setH1StateFilter(e.target.value)}>
                    <option value="all">{tr('hackerone.allStates')}</option>
                    {H1_REPORT_STATES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </label>
              )}
              {h1Reports.reports.length === 0 && <p className="empty">{tr('hackerone.empty')}</p>}
              <ul className="findings">
                {h1Reports.reports
                  .filter((r) => h1StateFilter === 'all' || r.state === h1StateFilter)
                  .map((r) => (
                    <li key={r.id}>
                      <span className={`state ${r.state}`}>{r.state}</span>{' '}
                      <span className={`severity ${r.severityRating}`}>{r.severityRating}</span>{' '}
                      <strong>{r.title}</strong>
                      <span className="hint">
                        {' '}— #{r.id}
                        {r.teamHandle ? tr('hackerone.program', { handle: r.teamHandle }) : ''}
                        {r.createdAt ? ` • ${new Date(r.createdAt).toLocaleDateString(locale)}` : ''}
                      </span>{' '}
                      <button className="ghost small" onClick={() => void window.bountyAPI.openHackerOneReport(r.url)}>
                        {tr('hackerone.open')}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </section>
        )}

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'stats') ?? undefined}>
          <div className="card-head"><h2>{tr('stats.title')}</h2>{panelThemeButton('stats')}</div>
          {stats.totalScans === 0 && <p className="empty">{tr('stats.empty')}</p>}
          {stats.totalScans > 0 && (
            <div>
              <p className="hint">
                <strong>{tr('stats.scanCount', { n: stats.totalScans })}</strong> • <strong>{tr('stats.findingCount', { n: stats.totalFindings })}</strong> • {tr('stats.avgLabel')}{' '}
                <strong>{tr('stats.perScan', { avg: stats.avgFindingsPerScan.toFixed(1) })}</strong>
              </p>
              <h3 className="mt">{tr('stats.bySeverity')}</h3>
              {SEVERITIES.map((sev) => {
                const count = stats.bySeverity[sev];
                const max = Math.max(1, ...SEVERITIES.map((s) => stats.bySeverity[s]));
                return (
                  <div className="bar-row" key={sev}>
                    <span className={`severity ${sev}`}>{sev}</span>
                    <div className="bar-track"><div className={`bar-fill ${sev}`} style={{ width: `${(count / max) * 100}%` }} /></div>
                    <span className="bar-count">{count}</span>
                  </div>
                );
              })}
              {stats.byProgram.length > 0 && (
                <div>
                  <h3 className="mt">{tr('stats.byProgram')}</h3>
                  <ul className="findings">
                    {stats.byProgram.map((p) => (
                      <li key={p.program}>
                        <strong>{p.program}</strong>
                        <span className="hint"> — {tr('stats.scanCount', { n: p.scans })} • {tr('stats.findingCount', { n: p.findings })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {stats.recurring.length > 0 && (
                <div>
                  <h3 className="mt">{tr('stats.recurring')}</h3>
                  <ul className="findings">
                    {stats.recurring.map((r) => (
                      <li key={r.title}>
                        <span className={`severity ${r.severity}`}>{r.severity}</span>{' '}
                        <strong>{r.title}</strong>
                        <span className="hint">{tr('stats.recurringScans', { n: r.scans })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {stats.trend.length > 0 && (
                <div>
                  <h3 className="mt">{tr('stats.trend')}</h3>
                  {stats.trend.map((t) => {
                    const max = Math.max(1, ...stats.trend.map((x) => x.findings));
                    return (
                      <div className="bar-row" key={t.id}>
                        <span className="hint">{new Date(t.date).toLocaleDateString(locale, { day: '2-digit', month: 'short' })}</span>
                        <div className="bar-track"><div className="bar-fill" style={{ width: `${(t.findings / max) * 100}%` }} /></div>
                        <span className="bar-count">{t.findings}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
        )}

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'weekly') ?? undefined}>
          <div className="card-head"><h2>{tr('weekly.title')}</h2>{panelThemeButton('weekly')}</div>
          <p className="hint">
            {new Date(weekly.weekStart).toLocaleDateString(locale, { day: '2-digit', month: 'short' })} –{' '}
            {new Date(weekly.weekEnd).toLocaleDateString(locale, { day: '2-digit', month: 'short', year: 'numeric' })} {tr('weekly.rangeSuffix')}
          </p>
          {weekly.scansThisWeek === 0 && weekly.scansPrevWeek === 0 && (
            <p className="empty">{tr('weekly.empty')}</p>
          )}
          {(weekly.scansThisWeek > 0 || weekly.scansPrevWeek > 0) && (
            <div>
              <p className="hint">
                {tr('weekly.scansThis')} <strong>{weekly.scansThisWeek}</strong> ({tr('weekly.lastWeek', { n: weekly.scansPrevWeek })}) • {tr('weekly.findingsThis')}{' '}
                <strong>{weekly.findingsThisWeek}</strong> ({tr('weekly.lastWeek', { n: weekly.findingsPrevWeek })})
              </p>
              <h3 className="mt">{tr('weekly.bySeverity')}</h3>
              {SEVERITIES.map((sev) => {
                const count = weekly.bySeverity[sev];
                const max = Math.max(1, ...SEVERITIES.map((s) => weekly.bySeverity[s]));
                return (
                  <div className="bar-row" key={sev}>
                    <span className={`severity ${sev}`}>{sev}</span>
                    <div className="bar-track"><div className={`bar-fill ${sev}`} style={{ width: `${(count / max) * 100}%` }} /></div>
                    <span className="bar-count">{count}</span>
                  </div>
                );
              })}
              {weekly.newFindings.length > 0 && (
                <div>
                  <h3 className="mt">{tr('weekly.newFindings', { n: weekly.newFindings.length })}</h3>
                  <ul className="findings">
                    {weekly.newFindings.map((f) => (
                      <li key={f.title}>
                        <span className={`severity ${f.severity}`}>{f.severity}</span>{' '}
                        <strong>{f.title}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {weekly.goneFindings.length > 0 && (
                <div>
                  <h3 className="mt">{tr('weekly.goneFindings', { n: weekly.goneFindings.length })}</h3>
                  <ul className="findings">
                    {weekly.goneFindings.map((f) => (
                      <li key={f.title}>
                        <span className={`severity ${f.severity}`}>{f.severity}</span>{' '}
                        <strong>{f.title}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {weekly.recurringFindings.length > 0 && (
                <div>
                  <h3 className="mt">{tr('weekly.recurringFindings', { n: weekly.recurringFindings.length })}</h3>
                  <ul className="findings">
                    {weekly.recurringFindings.map((f) => (
                      <li key={f.title}>
                        <span className={`severity ${f.severity}`}>{f.severity}</span>{' '}
                        <strong>{f.title}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {weekly.topTargets.length > 0 && (
                <div>
                  <h3 className="mt">{tr('weekly.topTargets')}</h3>
                  <ul className="findings">
                    {weekly.topTargets.map((t) => (
                      <li key={t.target}>
                        <strong>{t.target}</strong>
                        <span className="hint"> — {tr('stats.scanCount', { n: t.scans })} • {tr('stats.findingCount', { n: t.findings })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <h3 className="mt">{tr('weekly.perDay')}</h3>
              {weekly.scansByDay.map((d) => {
                const max = Math.max(1, ...weekly.scansByDay.map((x) => x.findings));
                return (
                  <div className="bar-row" key={d.date}>
                    <span className="hint">{new Date(d.date).toLocaleDateString(locale, { day: '2-digit', month: 'short' })}</span>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${(d.findings / max) * 100}%` }} /></div>
                    <span className="bar-count">{d.findings}</span>
                  </div>
                );
              })}
              <div className="actions">
                <button className="ghost" onClick={() => void exportReport(weeklySummaryMarkdown(weekly, lang), tr('weekly.exportTitle'), 'md')}>{tr('weekly.export')}</button>
              </div>
              {exportMsg && <p className="note">{exportMsg}</p>}
            </div>
          )}
        </section>
        )}

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'schedules') ?? undefined}>
          <div className="card-head"><h2>{tr('schedules.title')}</h2>{panelThemeButton('schedules')}</div>
          <p className="hint">
            {tr('schedules.hint')}
          </p>
          <div className="provider">
            <label>{tr('schedules.nameLabel')}</label>
            <input value={schedForm.name} onChange={(e) => setSchedForm((f) => ({ ...f, name: e.target.value }))} placeholder={tr('schedules.namePlaceholder')} />
          </div>
          <div className="provider">
            <label>{tr('schedules.targetLabel')}</label>
            <input value={schedForm.target} onChange={(e) => setSchedForm((f) => ({ ...f, target: e.target.value }))} placeholder={tr('schedules.targetPlaceholder')} />
          </div>
          <div className="provider">
            <label>{tr('schedules.toolLabel')}</label>
            <div className="theme-picker">
              {(['nmap', 'nuclei', 'sqlmap'] as const).map((t) => (
                <label key={t}>
                  <input
                    type="checkbox"
                    checked={schedForm.tools.includes(t)}
                    onChange={(e) =>
                      setSchedForm((f) => ({
                        ...f,
                        tools: e.target.checked ? [...f.tools, t] : f.tools.filter((x) => x !== t),
                      }))
                    }
                  />
                  {t}
                </label>
              ))}
            </div>
          </div>
          <div className="row">
            <div className="provider" style={{ flex: 1 }}>
              <label>{tr('schedules.frequency')}</label>
              <select
                value={schedForm.cadence}
                onChange={(e) => setSchedForm((f) => ({ ...f, cadence: e.target.value as 'daily' | 'weekly' }))}
                style={{ width: '100%', background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 8, padding: 10, font: 'inherit' }}
              >
                <option value="daily">{tr('schedules.daily')}</option>
                <option value="weekly">{tr('schedules.weekly')}</option>
              </select>
            </div>
            <div className="provider" style={{ flex: 1 }}>
              <label>{tr('schedules.timeLabel')}</label>
              <input type="time" value={schedForm.timeOfDay} onChange={(e) => setSchedForm((f) => ({ ...f, timeOfDay: e.target.value }))} />
            </div>
          </div>
          {schedForm.cadence === 'weekly' && (
            <div className="provider">
              <label>{tr('schedules.daysLabel')}</label>
              <div className="theme-picker">
                {DAY_KEYS.map((key, d) => (
                  <label key={d}>
                    <input
                      type="checkbox"
                      checked={schedForm.daysOfWeek.includes(d)}
                      onChange={(e) =>
                        setSchedForm((f) => ({
                          ...f,
                          daysOfWeek: e.target.checked ? [...f.daysOfWeek, d].sort() : f.daysOfWeek.filter((x) => x !== d),
                        }))
                      }
                    />
                    {tr(key)}
                  </label>
                ))}
              </div>
            </div>
          )}
          <label className="provider">
            <input type="checkbox" checked={schedForm.enabled} onChange={(e) => setSchedForm((f) => ({ ...f, enabled: e.target.checked }))} />{' '}
            {tr('schedules.active')}
          </label>
          <div className="actions">
            <button onClick={() => void saveSchedule()}>{schedForm.id ? tr('schedules.saveChanges') : tr('schedules.add')}</button>
            {schedForm.id && (
              <button className="ghost" onClick={() => setSchedForm({ id: null, name: '', target: '', tools: ['nmap'], cadence: 'daily', timeOfDay: '02:00', daysOfWeek: [1], enabled: true })}>
                {tr('schedules.cancel')}
              </button>
            )}
          </div>
          {schedMsg && <p className="note">{schedMsg}</p>}
          {schedules.length === 0 && <p className="empty">{tr('schedules.empty')}</p>}
          {schedules.length > 0 && (
            <ul className="findings mt">
              {schedules.map((s) => (
                <li key={s.id}>
                  <div className="step-row">
                    <div>
                      <strong>{s.name}</strong>{' '}
                      <span className="hint">{s.enabled ? tr('schedules.activeState') : tr('schedules.inactiveState')} • {s.cadence === 'daily' ? tr('schedules.dailyState') : tr('schedules.weeklyState')} {s.timeOfDay} • {s.tools.join(', ')}</span>
                      <p className="hint">
                        {tr('schedules.targetLine', { target: s.target })}
                        <br />
                        {tr('schedules.next', { date: new Date(s.nextRunAt).toLocaleString(locale) })}
                        {s.lastRunAt ? tr('schedules.last', { date: new Date(s.lastRunAt).toLocaleString(locale) }) : tr('schedules.never')}
                      </p>
                    </div>
                    <div className="actions">
                      <button className="ghost small" onClick={() => void runScheduleNow(s)}>{tr('schedules.runNow')}</button>
                      <button className="ghost small" onClick={() => editSchedule(s)}>{tr('schedules.edit')}</button>
                      <button className="ghost small" onClick={() => void toggleSchedule(s)}>{s.enabled ? tr('schedules.disable') : tr('schedules.enable')}</button>
                      <button className="ghost small" onClick={() => void deleteSchedule(s.id)}>{tr('common.delete')}</button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        )}

        {!settings.focusMode && (
        <section className="card" data-theme={resolvePanelTheme(settings.panelThemes, 'settings') ?? undefined}>
          <div className="card-head"><h2>{tr('settings.title')}</h2>{panelThemeButton('settings')}</div>
          <p className="hint">{tr('settings.keyHint1')} <code>safeStorage</code> {tr('settings.keyHint2')}</p>
          {PROVIDERS.map((p) => (
            <div className="provider" key={p.id}>
              <label>
                {p.label} {configured.includes(p.id) && <span className="configured">{tr('settings.saved')}</span>}
                <span className="hint">{tr(p.hintKey)}</span>
              </label>
              <div className="row">
                <input
                  type="password"
                  placeholder={tr('settings.apiKeyPlaceholder', { label: p.label })}
                  value={keyInputs[p.id] ?? ''}
                  onChange={(e) => setKeyInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                />
                <button onClick={() => void saveKey(p.id)}>{tr('settings.save')}</button>
                {configured.includes(p.id) && (
                  <button
                    className="ghost"
                    onClick={() => {
                      void window.bountyAPI.deleteApiKey(p.id).then(() => setConfigured((prev) => prev.filter((x) => x !== p.id)));
                    }}
                  >
                    {tr('common.delete')}
                  </button>
                )}
              </div>
            </div>
          ))}
          {keyMsg && <p className="note">{keyMsg}</p>}
          <p className="hint">{tr('settings.ollamaNote1')} <code>llama3.1:8b</code>{tr('settings.ollamaNote2')} <code>OLLAMA_MODEL</code> {tr('settings.ollamaNote3')}</p>

          <h2 className="mt">{tr('settings.h1Title')}</h2>
          <p className="hint">{tr('settings.h1Hint1')} <code>safeStorage</code> {tr('settings.h1Hint2')}</p>
          <div className="provider">
            <label>
              HackerOne {h1Status.configured && <span className="configured">{tr('settings.saved')}{h1Status.username ? ` (${h1Status.username})` : ''}</span>}
            </label>
            <div className="row">
              <input
                type="text"
                placeholder="API username"
                value={h1Username}
                onChange={(e) => setH1Username(e.target.value)}
              />
              <input
                type="password"
                placeholder="API token"
                value={h1Token}
                onChange={(e) => setH1Token(e.target.value)}
              />
              <button onClick={() => void saveHackerOne()}>{tr('settings.save')}</button>
              {h1Status.configured && (
                <button
                  className="ghost"
                  onClick={() => {
                    void window.bountyAPI.deleteHackerOne().then(() => setH1Status({ configured: false, username: null }));
                  }}
                >
                  {tr('common.delete')}
                </button>
              )}
            </div>
          </div>
          {h1Msg && <p className="note">{h1Msg}</p>}

          <h2 className="mt">{tr('settings.notificationsTitle')}</h2>
          <label className="provider">
            <input
              type="checkbox"
              checked={settings.notificationsEnabled}
              onChange={(e) => void toggleNotifications(e.target.checked)}
            />{' '}
            {tr('settings.notificationsLabel')}
          </label>
          <p className="hint">{tr('settings.notificationsHint')}</p>

          <h2 className="mt">{tr('settings.appearanceTitle')}</h2>
          <div className="theme-picker">
            {([
              ['system', 'settings.themeSystem'],
              ['dark', 'settings.themeDark'],
              ['light', 'settings.themeLight'],
            ] as const).map(([value, labelKey]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="theme"
                  checked={settings.theme === value}
                  onChange={() => void changeTheme(value)}
                />
                {tr(labelKey)}
              </label>
            ))}
          </div>

          <h3 className="mt">{tr('settings.highContrastTitle')}</h3>
          <div className="theme-picker">
            {HIGH_CONTRAST_CHOICES.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="highContrast"
                  checked={settings.highContrast === value}
                  onChange={() => void changeHighContrast(value)}
                />
                {tr(HIGH_CONTRAST_LABEL_KEYS[value])}
              </label>
            ))}
          </div>
          <p className="hint">{tr(hcStatusKey)}</p>

          <h3 className="mt">{tr('settings.fontSizeTitle')}</h3>
          <div className="theme-picker">
            {FONT_SIZE_CHOICES.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="fontSize"
                  checked={settings.fontSize === value}
                  onChange={() => void changeFontSize(value)}
                />
                {tr(FONT_SIZE_LABEL_KEYS[value])}
              </label>
            ))}
          </div>

          <h3 className="mt">{tr('settings.accentTitle')}</h3>
          <div className="accent-row">
            {ACCENT_PRESETS.map((p) => (
              <button
                key={p.id}
                className="accent-swatch"
                style={{ background: p.light }}
                aria-pressed={settings.accent.kind === 'preset' && settings.accent.preset === p.id}
                title={tr(`accent.preset.${p.id}`)}
                onClick={() => void changeAccent({ kind: 'preset', preset: p.id })}
              />
            ))}
            <label className="accent-custom">
              <input
                type="color"
                value={settings.accent.kind === 'custom' ? settings.accent.hex : resolveAccent(settings.accent).light}
                onChange={(e) => void changeAccent({ kind: 'custom', hex: e.target.value })}
              />
              {tr('settings.accentCustom')}
            </label>
            <button className="ghost small" disabled={isDefaultAccent(settings.accent)} onClick={() => void changeAccent(DEFAULT_ACCENT)}>
              {tr('settings.accentReset')}
            </button>
            <span className="hint">{tr('settings.accentCurrent', { hex: resolveAccent(settings.accent).light })}</span>
          </div>

          <h3 className="mt">{tr('settings.themeFileTitle')}</h3>
          <p className="hint">{tr('settings.themeFileHint')}</p>
          <div className="actions">
            <button onClick={() => void exportTheme()}>{tr('settings.themeFileExport')}</button>
            <button className="ghost" onClick={() => void importTheme()}>{tr('settings.themeFileImport')}</button>
          </div>
          {themeMsg && <p className="note">{themeMsg}</p>}

          <h2 className="mt">{tr('settings.backupTitle')}</h2>
          <p className="hint">
            {tr('settings.backupHint1')}
            <strong> {tr('settings.backupHintStrong')}</strong> {tr('settings.backupHint2')}
          </p>
          <div className="actions">
            <button onClick={() => void exportBackup()}>{tr('settings.backupExport')}</button>
            <button className="ghost" onClick={() => void importBackup()}>{tr('settings.backupImport')}</button>
          </div>
          {backupMsg && <p className="note">{backupMsg}</p>}

          <h2 className="mt">{tr('settings.auditTitle')}</h2>
          <p className="hint">
            {tr('settings.auditHint')}
          </p>
          <p className="hint">
            {auditInfo === null
              ? tr('settings.auditChecking')
              : auditInfo.lines === 0
                ? tr('settings.auditEmpty')
                : tr('settings.auditSummary', {
                    lines: auditInfo.lines.toLocaleString(locale),
                    first: auditInfo.firstTs ? new Date(auditInfo.firstTs).toLocaleString(locale) : '?',
                    last: auditInfo.lastTs ? new Date(auditInfo.lastTs).toLocaleString(locale) : '?',
                    skipped: auditInfo.skipped > 0 ? tr('settings.auditSkipped', { n: auditInfo.skipped }) : '',
                  })}
          </p>
          <div className="actions">
            <button onClick={() => void exportAuditLog('jsonl')}>{tr('settings.auditExportJsonl')}</button>
            <button className="ghost" onClick={() => void exportAuditLog('csv')}>{tr('settings.auditExportCsv')}</button>
          </div>
          {auditMsg && <p className="note">{auditMsg}</p>}

          <h2 className="mt">{tr('settings.updatesTitle')}</h2>
          <p className="hint">
            {tr('settings.updatesHint1')} <code>mybooam/bountyswarm</code>{tr('settings.updatesHint2')}"{tr('settings.installRestart')}"{tr('settings.updatesHint3')}
          </p>
          <p className="hint">
            {tr('settings.currentVersion', { version: updateState?.currentVersion ?? '?' })}
            {updateState?.lastCheckedAt ? tr('settings.lastChecked', { date: new Date(updateState.lastCheckedAt).toLocaleString(locale) }) : ''}
          </p>
          {updateState && <p className="note">{formatUpdateStatus(updateState, lang)}</p>}
          <label className="provider">
            <input
              type="checkbox"
              checked={settings.updatesEnabled}
              onChange={(e) => void toggleUpdates(e.target.checked)}
            />{' '}
            {tr('settings.updatesAuto')}
          </label>
          <div className="actions">
            <button onClick={() => void checkForUpdates()} disabled={updateState?.status === 'checking' || updateState?.status === 'downloading'}>
              {tr('settings.checkUpdates')}
            </button>
            {updateState?.status === 'available' && (
              <button onClick={() => void downloadUpdate()}>{tr('settings.downloadUpdate')}</button>
            )}
            {updateState?.status === 'downloaded' && (
              <button onClick={() => void installUpdate()}>{tr('settings.installRestart')}</button>
            )}
          </div>

          <h2 className="mt">{tr('settings.templatesTitle')}</h2>
          <p className="hint">
            {tr('settings.templatesHint1')}{' '}
            <code>http/technologies</code> {tr('settings.templatesHint2')}
          </p>
          <div className="provider">
            <label>{tr('settings.templatesStatus')}</label>
            {tplStatus === null ? (
              <p className="hint">{tr('settings.templatesChecking')}</p>
            ) : (
              <p className="hint">
                {tr('settings.templatesBundled', { n: tplStatus.bundledCount })} • {tr('settings.templatesOfficial')}{' '}
                {tplStatus.officialCount > 0 ? (
                  <span className="configured">
                    <strong>{tr('settings.templatesOfficialCount', { n: tplStatus.officialCount })}</strong>
                    {tplStatus.officialVersion ? ` (${tplStatus.officialVersion})` : ''}
                    {tplStatus.officialUpdatedAt ? tr('settings.templatesUpdatedAt', { date: new Date(tplStatus.officialUpdatedAt).toLocaleDateString(locale) }) : ''}
                  </span>
                ) : (
                  <span className="error">{tr('settings.templatesNotDownloaded')}</span>
                )}
                <br />
                <span>{tr('settings.templatesDir')} <code>{tplStatus.officialDir}</code></span>
              </p>
            )}
            <div className="actions">
              <button onClick={() => void updateTemplates()} disabled={tplUpdating}>
                {tplUpdating ? tr('settings.templatesDownloading') : tplStatus && tplStatus.officialCount > 0 ? tr('settings.templatesUpdate') : tr('settings.templatesDownload')}
              </button>
              <button className="ghost" onClick={() => window.bountyAPI.getNucleiTemplatesStatus().then(setTplStatus).catch(() => undefined)}>
                Periksa lagi
              </button>
            </div>
          </div>
          {tplMsg && <p className="note">{tplMsg}</p>}

          <h2 className="mt">{tr('settings.scopeTitle')}</h2>
          <p className="hint">
            {tr('settings.scopeHint1')} <code>*.example.com</code> {tr('settings.scopeHint2')}<code>-</code>/<code>_</code>{tr('settings.scopeHint3')} <code>scope.json</code> {tr('settings.scopeHint4')}
          </p>
          {scopeDraft.length === 0 && <p className="hint">{tr('settings.noPrograms')}</p>}
          {scopeDraft.map((p, i) => (
            <div className="provider" key={i}>
              <label>{tr('settings.programLabel', { n: i + 1 })}</label>
              <div className="row">
                <input
                  type="text"
                  placeholder={tr('settings.programHandlePlaceholder')}
                  value={p.handle}
                  onChange={(e) => updateProgram(i, { handle: e.target.value })}
                />
                <input
                  type="text"
                  placeholder={tr('settings.programDomainsPlaceholder')}
                  value={p.domains.join(', ')}
                  onChange={(e) => updateProgram(i, { domains: e.target.value.split(',').map((d) => d.trim()).filter(Boolean) })}
                />
              </div>
              <div className="row">
                {SCOPE_TOOLS.map((t) => (
                  <label key={t.id} className="hint">
                    <input
                      type="checkbox"
                      checked={p.tools.includes(t.id)}
                      onChange={(e) =>
                        updateProgram(i, { tools: e.target.checked ? [...p.tools, t.id] : p.tools.filter((x) => x !== t.id) })
                      }
                    />{' '}
                    {t.label}
                  </label>
                ))}
                <input
                  type="text"
                  placeholder={tr('settings.programNotesPlaceholder')}
                  value={p.notes ?? ''}
                  onChange={(e) => updateProgram(i, { notes: e.target.value })}
                />
                <button className="ghost" onClick={() => setScopeDraft((prev) => prev.filter((_, j) => j !== i))}>
                  {tr('common.delete')}
                </button>
              </div>
            </div>
          ))}
          <div className="actions">
            <button className="ghost" onClick={() => setScopeDraft((prev) => [...prev, { handle: '', domains: [], tools: ['nmap', 'nuclei', 'sqlmap'] }])}>
              {tr('settings.addProgram')}
            </button>
            <button onClick={() => void saveScope()}>{tr('settings.saveScope')}</button>
            <button className="ghost" onClick={() => void exportScope()}>{tr('settings.exportScope')}</button>
            <button className="ghost" onClick={() => void importScope()}>{tr('settings.importScope')}</button>
          </div>
          {scopeMsg && <p className="note">{scopeMsg}</p>}
        </section>
        )}
      </main>

      {approval && (
        <div className="modal-overlay">
          <div className="modal">
            <h2>{tr('modal.approval.title')}</h2>
            <p>
              {tr('modal.approval.agent')} <strong>Executor</strong> {tr('modal.approval.wantsToRun')} <code>{approval.tool}</code> {tr('modal.approval.onTarget')}{' '}
              <strong>{approval.target}</strong>.
            </p>
            <ul className="args">
              {approval.tool === 'run_nmap' && 'ports' in approval.args && (
                <>
                  <li>{tr('modal.approval.ports')} <code>{approval.args.ports}</code></li>
                  <li>{tr('modal.approval.serviceScan')} <code>{approval.args.serviceScan ? tr('modal.approval.yes') : tr('modal.approval.no')}</code></li>
                  <li>{tr('modal.approval.method')}<code>-sT</code>{tr('modal.approval.methodSuffix')}</li>
                </>
              )}
              {approval.tool === 'run_nuclei' && 'templates' in approval.args && (
                <>
                  <li>{tr('modal.approval.template')} <code>{approval.args.templates}</code></li>
                  {approval.args.severity && <li>{tr('modal.approval.severity')} <code>{approval.args.severity}</code></li>}
                  <li>{tr('modal.approval.nucleiMode')}<code>-duc</code>)</li>
                </>
              )}
              {approval.tool === 'run_sqlmap' && (
                <>
                  <li>{tr('modal.approval.levelRisk')} <code>1 / 1</code> {tr('modal.approval.lightest')}</li>
                  <li>{tr('modal.approval.sqlmapMode')}</li>
                </>
              )}
            </ul>
            <p className="hint">{tr('modal.approval.note')}</p>
            <div className="actions">
              <button onClick={() => void answerApproval(true)}>{tr('common.approve')}</button>
              <button className="ghost" onClick={() => void answerApproval(false)}>{tr('modal.approval.reject')}</button>
            </div>
          </div>
        </div>
      )}

      {detailFinding && (
        <div className="modal-overlay" onClick={() => setDetailFinding(null)}>
          <div className="modal detail" onClick={(e) => e.stopPropagation()}>
            <p>
              <span className={`severity ${detailFinding.finding.severity}`}>{detailFinding.finding.severity}</span>{' '}
              <span className="hint">confidence {detailFinding.finding.confidence}</span>
            </p>
            <h2>{detailFinding.finding.title}</h2>
            <p className="hint">
              {tr('modal.detail.target')} <strong>{detailFinding.context.target}</strong>
              {detailFinding.context.program ? tr('modal.detail.program', { program: detailFinding.context.program }) : tr('modal.detail.local')}
              {typeof detailFinding.context.scannedAt === 'number' ? ` • ${new Date(detailFinding.context.scannedAt).toLocaleString(locale)}` : ''}
              {detailFinding.context.scheduled ? tr('modal.detail.scheduled') : ''}
              <br />
              {tr('modal.detail.source', { source: detailFinding.context.source })}
              {detailFinding.context.tools.length > 0 ? tr('modal.detail.tools', { tools: detailFinding.context.tools.join(', ') }) : ''}
            </p>
            {(detailFinding.finding.evidence ?? '').trim() !== '' && (
              <>
                <h3>{tr('modal.detail.evidence')}</h3>
                <pre className="detail-evidence">{detailFinding.finding.evidence}</pre>
              </>
            )}
            {(detailFinding.finding.reproduction ?? '').trim() !== '' && (
              <>
                <h3>{tr('modal.detail.reproduction')}</h3>
                <pre className="detail-evidence">{detailFinding.finding.reproduction}</pre>
              </>
            )}
            {(detailFinding.finding.recommendation ?? '').trim() !== '' && (
              <>
                <h3>{tr('modal.detail.recommendation')}</h3>
                <pre className="detail-evidence">{detailFinding.finding.recommendation}</pre>
              </>
            )}
            <div className="actions">
              <button onClick={() => void copyDetailEvidence()}>{copiedDetail ? tr('modal.detail.copied') : tr('modal.detail.copy')}</button>
              <button className="ghost" onClick={() => setDetailFinding(null)}>{tr('common.closeEsc')}</button>
            </div>
          </div>
        </div>
      )}

      {showHelp && (
        <div className="modal-overlay" onClick={() => setShowHelp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{tr('modal.help.title')}</h2>
            <ul className="findings">
              {SHORTCUTS.map((s) => (
                <li key={s.id}>
                  <span className="kbd">{formatShortcutLabel(s, isMac)}</span>{' '}
                  <span className="hint">{tr(s.descriptionKey)}</span>
                </li>
              ))}
            </ul>
            <p className="hint">
              {tr('modal.help.note')}
            </p>
            <div className="actions">
              <button className="ghost" onClick={() => setShowHelp(false)}>{tr('common.closeEsc')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
