// QA throughput metrics, computed only from tc_events. One definition for every screen and export, so
// "approved per day" can be reconciled against a manual tally. Days are Asia/Jakarta (WIB, UTC+7, no DST):
// work done between 00:00 and 07:00 WIB belongs to that WIB day, not the previous UTC one.
import { deriveReview, eventTime, type Court, type TcEvent } from './review';

const WIB_OFFSET_MS = 7 * 3600_000;

// 'YYYY-MM-DD' in WIB for an ISO timestamp; '' when unparsable.
export function wibDay(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

// Today's date at the office. Never `toISOString().slice(0, 10)`: until 07:00 WIB that is still yesterday.
export const wibToday = (now = Date.now()): string => wibDay(new Date(now).toISOString());

export interface DayStats {
  day: string;
  submitted: number; // distinct test cases with a non-Open run that day (vendor output)
  approved: number; returned: number; rejected: number; // distinct test cases per decision that day (internal output)
  migrated: boolean; // some of the day's events come from the legacy migration, so the day is approximate
}

const isMigrated = (e: TcEvent) => e.id.startsWith('migrated:');

/* Per WIB day in [from, to] (inclusive, 'YYYY-MM-DD'). A test case counts once per decision per day however many
   times it was re-decided, and every decision counts on the day it was made: a reject on Monday and an approve on
   Wednesday give Monday one reject and Wednesday one approve. */
export function dailyStats(events: TcEvent[], from: string, to: string): DayStats[] {
  const days = new Map<string, { submitted: Set<string>; approved: Set<string>; returned: Set<string>; rejected: Set<string>; migrated: boolean }>();
  for (let d = from; d && d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)) {
    days.set(d, { submitted: new Set(), approved: new Set(), returned: new Set(), rejected: new Set(), migrated: false });
  }
  for (const e of events) {
    const b = days.get(wibDay(eventTime(e)));
    if (!b) continue;
    if (isMigrated(e)) b.migrated = true;
    if (e.kind === 'run' && e.status && e.status !== 'Open') b.submitted.add(e.testcase_id);
    if (e.kind === 'review' && (e.decision === 'approved' || e.decision === 'returned' || e.decision === 'rejected')) b[e.decision].add(e.testcase_id);
  }
  return [...days].map(([day, b]) => ({ day, submitted: b.submitted.size, approved: b.approved.size, returned: b.returned.size, rejected: b.rejected.size, migrated: b.migrated }));
}

export interface QueueStats { vendor: number; internal: number; done: number; total: number; reasons: Record<string, number> }

/* Where every test case is right now. testcaseIds are all live cases in scope, so a case with no events counts as
   the vendor's (not run yet). reasons = open return/reject reasons, i.e. why the vendor's queue exists. */
export function queueStats(testcaseIds: string[], events: TcEvent[]): QueueStats {
  const by = new Map<string, TcEvent[]>();
  for (const e of events) by.set(e.testcase_id, [...(by.get(e.testcase_id) ?? []), e]);
  const out: QueueStats = { vendor: 0, internal: 0, done: 0, total: testcaseIds.length, reasons: {} };
  for (const id of testcaseIds) {
    const v = deriveReview(by.get(id) ?? []);
    out[v.court as Court]++;
    if ((v.state === 'returned' || v.state === 'rejected') && v.lastReview?.reason) out.reasons[v.lastReview.reason] = (out.reasons[v.lastReview.reason] ?? 0) + 1;
  }
  return out;
}

export const sumDays = (d: DayStats[]) => d.reduce((s, x) => ({ submitted: s.submitted + x.submitted, approved: s.approved + x.approved, returned: s.returned + x.returned, rejected: s.rejected + x.rejected }), { submitted: 0, approved: 0, returned: 0, rejected: 0 });
