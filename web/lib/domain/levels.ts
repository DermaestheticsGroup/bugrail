// Severity and priority levels (Master > Severity & Priority) and the due date a priority implies.
// Bugs store the level name. Colours come from the level's position, so a renamed level keeps its colour.
import type { Row } from '../db-types';

export type LevelKind = 'severity' | 'priority';
export interface Level { code: string; name: string; order: number; slaHours: number }

export const LEVEL_KINDS: LevelKind[] = ['severity', 'priority'];
export const LEVEL_LABEL: Record<LevelKind, string> = { severity: 'Severity', priority: 'Priority' };
const PALETTE = ['#B0203A', '#D64550', '#D98A2B', '#4E88C7'];
const OTHER = '#6B7280';

const lv = (code: string, name: string, order: number, slaHours = 0): Level => ({ code, name, order, slaHours });
export const DEFAULT_LEVELS: Record<LevelKind, Level[]> = {
  severity: [lv('CRITICAL', 'Critical', 1), lv('HIGH', 'High', 2), lv('MEDIUM', 'Medium', 3), lv('LOW', 'Low', 4)],
  priority: [lv('URGENT', 'Urgent', 1, 24), lv('HIGH', 'High', 2, 72), lv('MEDIUM', 'Medium', 3, 168), lv('LOW', 'Low', 4, 336)],
};

export const levelId = (kind: LevelKind, code: string) => `${kind}:${code}`;

// Live levels in order, or the defaults while the master has never been saved.
export function levelList(kind: LevelKind, rows: Row[] | null | undefined): Level[] {
  const live = (rows ?? []).filter((r) => r.kind === kind && !r.deleted_at);
  const list = live.length
    ? live.map((r) => lv(String(r.id).slice(kind.length + 1), String(r.name ?? ''), Number(r.sort_order ?? 0), Number(r.sla_hours ?? 0)))
    : DEFAULT_LEVELS[kind].slice();
  return list.sort((a, b) => a.order - b.order);
}

/* The level a stored value belongs to. Old data calls the top priority Highest, Critical or Urgent; the master may have
   renamed it to any of those, so an alias only applies when the exact name is not a level. (The legacy app always read
   "Critical" as "Urgent", so once the top level was renamed to Critical its bugs vanished from every chart and filter.) */
export function resolveLevel(list: Level[], name: unknown): Level | null {
  const n = String(name ?? '').trim();
  if (!n) return null;
  return list.find((l) => l.name === n) ?? (['Highest', 'Critical', 'Urgent'].includes(n) ? list.find((l) => l.code === 'URGENT') ?? null : null);
}
export const levelName = (list: Level[], name: unknown): string => resolveLevel(list, name)?.name ?? String(name ?? '').trim();
export function levelColor(list: Level[], name: unknown): string {
  const l = resolveLevel(list, name);
  return (l && PALETTE[list.indexOf(l)]) || OTHER;
}

export interface Distribution { labels: string[]; counts: number[]; colors: string[] }
// Counts per level. Values that are no level (including empty) are shown, not dropped, so the parts add up to the total.
export function distribution(list: Level[], values: unknown[]): Distribution {
  const counts = new Map<string, number>();
  for (const v of values) { const n = levelName(list, v) || 'Belum diisi'; counts.set(n, (counts.get(n) ?? 0) + 1); }
  const labels = [...list.map((l) => l.name), ...[...counts.keys()].filter((n) => !list.some((l) => l.name === n))];
  return { labels, counts: labels.map((l) => counts.get(l) ?? 0), colors: labels.map((l) => levelColor(list, l)) };
}

export function slaLabel(hours: number): string {
  const d = Math.floor(hours / 24), h = hours % 24;
  return [d ? `${d} hari` : '', h ? `${h} jam` : ''].filter(Boolean).join(' ') || '-';
}

/* Due dates are typed and stored without a zone (YYYY-MM-DDTHH:mm, or the older YYYY-MM-DD meaning the end of that day).
   They are office time, WIB, whatever zone the device or server runs in. */
const WIB = '+07:00';
const WIB_MS = 7 * 3600_000;
export const DONE_CODES = ['CLOSED', 'REJECTED'];
type BugLike = { priority?: unknown; dueDate?: unknown; status?: unknown };

export function dueAt(b: BugLike): string {
  const d = String(b.dueDate ?? '');
  if (!b.priority) return ''; // no priority set: no deadline yet
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T23:59:59${WIB}` : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(d) ? `${d}:00${WIB}` : '';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toISOString();
}
export const isOverdue = (b: BugLike, now = Date.now()): boolean => {
  const due = dueAt(b);
  return !!due && !DONE_CODES.includes(String(b.status)) && Date.parse(due) < now;
};
export const toWibInput = (iso: string): string => { const t = Date.parse(iso); return Number.isNaN(t) ? '' : new Date(t + WIB_MS).toISOString().slice(0, 16); };
// The due date picking a priority suggests: report date + the level's SLA, as a form value.
export function suggestDue(list: Level[], priority: unknown, reportDate: unknown): string {
  const hours = resolveLevel(list, priority)?.slaHours ?? 0;
  const from = Date.parse(String(reportDate ?? ''));
  return hours && !Number.isNaN(from) ? toWibInput(new Date(from + hours * 3600_000).toISOString()) : '';
}
