/**
 * Audit log — MAIN PROCESS ONLY.
 * Every Boss command, tool call, agent decision and approval is appended
 * as one JSON line to `<userData>/logs/audit.log`. Never log secrets,
 * API keys, or tool output that may contain credentials.
 */
import { app } from 'electron';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type AuditEvent =
  | 'app.start'
  | 'boss.command'
  | 'planner.plan_created'
  | 'planner.llm_failed'
  | 'analyst.completed'
  | 'reporter.completed'
  | 'report.submitted'
  | 'approval.requested'
  | 'approval.granted'
  | 'approval.denied'
  | 'tool.called'
  | 'tool.blocked_no_approval'
  | 'tool.blocked_out_of_scope'
  | 'scope.saved'
  | 'scope.save_failed'
  | 'scope.exported'
  | 'scope.imported'
  | 'scan.recorded'
  | 'scan.record_failed'
  | 'scan.deleted'
  | 'report.attachments_uploaded'
  | 'report.attachments_skipped'
  | 'report.exported'
  | 'history.exported'
  | 'backup.exported'
  | 'backup.restored'
  | 'backup.restore_failed'
  | 'update.available'
  | 'update.downloaded'
  | 'update.installed'
  | 'update.check_failed'
  | 'audit.exported'
  | 'theme.exported'
  | 'theme.imported'
  | 'theme.import_failed'
  | 'hackerone.imported'
  | 'hackerone.import_failed'
  | 'notification.shown'
  | 'settings.saved'
  | 'schedule.created'
  | 'schedule.updated'
  | 'schedule.deleted'
  | 'schedule.ran'
  | 'schedule.run_failed'
  | 'schedule.skipped'
  | 'schedule.load_failed'
  | 'templates.updated'
  | 'templates.update_failed'
  | 'key.saved'
  | 'key.deleted'
  | 'key.save_failed'
  | 'error';

export interface AuditEntry {
  ts: string;
  event: AuditEvent;
  detail: Record<string, unknown>;
}

const REDACT = new Set(['apiKey', 'key', 'token', 'secret', 'password', 'authorization']);

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT.has(k.toLowerCase()) ? '[REDACTED]' : redact(v);
    }
    return out;
  }
  return value;
}

export function audit(event: AuditEvent, detail: Record<string, unknown> = {}): void {
  try {
    const dir = join(app.getPath('userData'), 'logs');
    mkdirSync(dir, { recursive: true });
    const entry: AuditEntry = { ts: new Date().toISOString(), event, detail: redact(detail) as Record<string, unknown> };
    appendFileSync(join(dir, 'audit.log'), JSON.stringify(entry) + '\n', 'utf-8');
  } catch {
    // Audit failure must never crash the app; main.ts also console.warns in dev.
    if (process.env.NODE_ENV !== 'production') console.warn('[audit] failed to write entry', event);
  }
}
