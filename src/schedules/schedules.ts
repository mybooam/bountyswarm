/**
 * Jadwal scan berkala — modul murni (tanpa Electron/fs).
 *
 * Keputusan keamanan (Fase 11): membuat/mengaktifkan jadwal ADALAH
 * persetujuan Bos untuk scan berkala itu — target + tool terkunci di
 * jadwal, dan tiap run memakai token approval sekali pakai yang diterbitkan
 * main process persis seperti persetujuan interaktif. Jadwal TIDAK
 * mengizinkan target/tool baru tanpa persetujuan baru. Jadwal hanya jalan
 * saat aplikasi terbuka (tidak ada daemon latar).
 */
import type { PlanStep } from '../../electron/preload';
import { hostOfTarget, type ScopeTool } from '../scope/scope';
import { isAllowedTarget } from '../security/validate';
import { DEFAULT_NUCLEI_TEMPLATES } from '../tools/nuclei';
import { CodedError } from '../i18n/errors';

export type ScheduleCadence = 'daily' | 'weekly';

export interface Schedule {
  id: string;
  name: string;
  target: string;
  tools: ScopeTool[];
  cadence: ScheduleCadence;
  /** Jam jalan (waktu lokal), format HH:MM. */
  timeOfDay: string;
  /** Hari jalan untuk mingguan: 0=Minggu … 6=Sabtu. Diabaikan untuk harian. */
  daysOfWeek: number[];
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
  nextRunAt: number;
}

export const SCHEDULE_TOOLS: ScopeTool[] = ['nmap', 'nuclei', 'sqlmap'];
export const MAX_SCHEDULES = 20;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Validasi input jadwal (dari renderer) → Schedule lengkap. Lempar error berbahasa Indonesia. */
export function validateSchedule(input: unknown, nowMs = Date.now()): Schedule {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new CodedError('schedule.invalid');
  }
  const o = input as Record<string, unknown>;
  const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `sched-${Math.random().toString(36).slice(2, 10)}`;
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > 100) throw new CodedError('schedule.invalidName');
  const target = typeof o.target === 'string' ? o.target.trim() : '';
  if (!target) throw new CodedError('schedule.emptyTarget');
  // isAllowedTarget menerima host polos — URL diekstrak host-nya dulu.
  const host = hostOfTarget(target);
  if (!host || !isAllowedTarget(host)) throw new CodedError('schedule.invalidTarget', { target });
  if (!Array.isArray(o.tools) || o.tools.length === 0) throw new CodedError('schedule.emptyTools');
  const tools = [...new Set(o.tools)] as ScopeTool[];
  for (const t of tools) {
    if (!SCHEDULE_TOOLS.includes(t)) throw new CodedError('schedule.unknownTool', { tool: String(t) });
  }
  if (tools.includes('nuclei') || tools.includes('sqlmap')) {
    if (!/^https?:\/\//i.test(target)) {
      throw new CodedError('schedule.nucleiNeedsUrl');
    }
  }
  if (tools.includes('sqlmap')) {
    let hasParam = false;
    try {
      hasParam = new URL(target).search.length > 1;
    } catch {
      hasParam = false;
    }
    if (!hasParam) throw new CodedError('schedule.sqlmapNeedsParam');
  }
  const cadence = o.cadence === 'weekly' ? 'weekly' : o.cadence === 'daily' ? 'daily' : null;
  if (!cadence) throw new CodedError('schedule.invalidCadence');
  const timeOfDay = typeof o.timeOfDay === 'string' ? o.timeOfDay.trim() : '';
  if (!TIME_RE.test(timeOfDay)) throw new CodedError('schedule.invalidTime');
  let daysOfWeek: number[] = [];
  if (cadence === 'weekly') {
    if (!Array.isArray(o.daysOfWeek) || o.daysOfWeek.length === 0) {
      throw new CodedError('schedule.weeklyNeedsDay');
    }
    daysOfWeek = [...new Set(o.daysOfWeek as number[])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (daysOfWeek.length === 0) throw new CodedError('schedule.invalidDays');
  }
  const enabled = o.enabled === undefined ? true : o.enabled === true;
  const createdAt = typeof o.createdAt === 'number' && o.createdAt > 0 ? o.createdAt : nowMs;
  const lastRunAt = typeof o.lastRunAt === 'number' && o.lastRunAt > 0 ? o.lastRunAt : null;

  const base: Schedule = {
    id,
    name,
    target,
    tools,
    cadence,
    timeOfDay,
    daysOfWeek,
    enabled,
    createdAt,
    lastRunAt,
    nextRunAt: 0,
  };
  base.nextRunAt = computeNextRun(base, new Date(nowMs));
  return base;
}

/** Validasi daftar jadwal utuh (file schedules.json). */
export function validateScheduleList(input: unknown): Schedule[] {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new CodedError('schedule.fileInvalid');
  }
  const arr = (input as Record<string, unknown>).schedules;
  if (!Array.isArray(arr)) throw new CodedError('schedule.fileNotArray');
  if (arr.length > MAX_SCHEDULES) throw new CodedError('schedule.tooMany', { max: MAX_SCHEDULES });
  const seen = new Set<string>();
  return arr.map((item) => {
    const s = validateSchedule(item);
    if (seen.has(s.id)) throw new CodedError('schedule.duplicateId', { id: s.id });
    seen.add(s.id);
    return s;
  });
}

/**
 * Hitung waktu jalan berikutnya (epoch ms, waktu lokal) yang strictly
 * setelah `from`. Harian: hari ini jam itu bila masih di depan, else besok.
 * Mingguan: hari cocok terdekat (termasuk hari ini bila jamnya masih depan).
 */
export function computeNextRun(schedule: Schedule, from: Date): number {
  const m = TIME_RE.exec(schedule.timeOfDay);
  if (!m) throw new CodedError('schedule.invalidTimeFormat');
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const candidate = new Date(from);
  candidate.setHours(hour, minute, 0, 0);
  if (schedule.cadence === 'daily') {
    if (candidate.getTime() <= from.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate.getTime();
  }
  for (let offset = 0; offset < 7; offset++) {
    const day = new Date(candidate);
    day.setDate(candidate.getDate() + offset);
    if (schedule.daysOfWeek.includes(day.getDay()) && day.getTime() > from.getTime()) {
      return day.getTime();
    }
  }
  // Tidak mungkin tercapai bila daysOfWeek valid, tapi jaga-jaga: minggu depan.
  const fallback = new Date(candidate);
  fallback.setDate(candidate.getDate() + 7);
  return fallback.getTime();
}

/** Apakah jadwal ini jatuh tempo untuk dijalankan sekarang? */
export function isScheduleDue(schedule: Schedule, nowMs: number): boolean {
  return schedule.enabled && schedule.nextRunAt <= nowMs;
}

/** Langkah pipeline untuk satu run jadwal (tool terkunci di jadwal).
 * Args tool dibangun Executor dari step (port/template default) —
 * PlanStep tidak membawa args; nuclei memakai step.templates. */
export function buildScheduleSteps(schedule: Schedule): PlanStep[] {
  const steps: PlanStep[] = [];
  for (const tool of schedule.tools) {
    if (tool === 'nmap') {
      steps.push({
        id: `sched-${schedule.id}-nmap`,
        title: `Port scan ${schedule.target}`,
        tool: 'nmap',
        target: schedule.target,
        requiresApproval: true,
      });
    } else if (tool === 'nuclei') {
      steps.push({
        id: `sched-${schedule.id}-nuclei`,
        title: `Nuclei ${schedule.target}`,
        tool: 'nuclei',
        target: schedule.target,
        requiresApproval: true,
        templates: DEFAULT_NUCLEI_TEMPLATES,
      });
    } else if (tool === 'sqlmap') {
      steps.push({
        id: `sched-${schedule.id}-sqlmap`,
        title: `SQLMap ${schedule.target}`,
        tool: 'sqlmap',
        target: schedule.target,
        requiresApproval: true,
      });
    }
  }
  return steps;
}
