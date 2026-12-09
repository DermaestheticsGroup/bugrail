// Turnaround per court, in WIB working days, from tc_events. Internal QA owes a decision on every submitted run;
// the vendor owes a resubmission on every returned or rejected case. A clock runs only while the ball is in that
// court, so waiting on the other side never counts against anyone. Time before the first run is not measured:
// nothing asked the vendor for that run yet (scope and deadlines live outside this log).
import { eventTime, type TcEvent } from './review';
import { wibDay } from './metrics';

// SLA targets in working days. Tika and the vendor agree these; change here, not per screen.
export const SLA_DAYS = { internal: 2, vendor: 3 } as const;

// Indonesian public holidays and collective leave that close the office ('YYYY-MM-DD', WIB). Extend each year.
export const HOLIDAYS = new Set<string>([
  '2026-12-24', '2026-12-25', '2026-12-31',
  '2027-01-01', '2027-02-06', '2027-03-10', '2027-03-11', '2027-03-26', '2027-04-02', '2027-05-01', '2027-05-06',
  '2027-05-17', '2027-05-21', '2027-06-01', '2027-08-17', '2027-12-25',
]);

const isWorkingDay = (day: string, holidays: Set<string>) => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays.has(day);
};
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);

/* Working days from `from` to `to` (ISO times): the number of WIB working days strictly after the start day up to and
   including the end day. Same day = 0; Friday to Monday = 1. Whole days keep it explainable to a person counting by hand. */
export function workingDaysBetween(from: string, to: string, holidays = HOLIDAYS): number {
  const a = wibDay(from), b = wibDay(to);
  if (!a || !b || b <= a) return 0;
  let n = 0;
  for (let d = nextDay(a); d <= b; d = nextDay(d)) if (isWorkingDay(d, holidays)) n++;
  return n;
}

export interface CourtTime { internal: number; vendor: number; visited: { internal: boolean; vendor: boolean }; open: { court: 'internal' | 'vendor'; since: string; days: number; overdue: boolean } | null }

// Total working days a test case spent in each court, plus the clock still running now (if any).
export function courtTime(events: TcEvent[], now: string, holidays = HOLIDAYS): CourtTime {
  const ev = events.slice().sort((x, y) => eventTime(x).localeCompare(eventTime(y)) || x.id.localeCompare(y.id));
  const out: CourtTime = { internal: 0, vendor: 0, visited: { internal: false, vendor: false }, open: null };
  let court: 'internal' | 'vendor' | null = null, since = '';
  const close = (at: string) => { if (court) out[court] += workingDaysBetween(since, at, holidays); };
  for (const e of ev) {
    const at = eventTime(e);
    let next: 'internal' | 'vendor' | null = court;
    if (e.kind === 'run' && e.status && e.status !== 'Open') next = 'internal';
    else if (e.kind === 'run' && court === 'internal') next = 'vendor';
    else if (e.kind === 'review') next = e.decision === 'approved' ? null : 'vendor';
    // A second run while QA already holds the case keeps QA's clock running from the first one.
    if (next !== court) { close(at); court = next; since = at; if (court) out.visited[court] = true; }
  }
  if (court) {
    const days = workingDaysBetween(since, now, holidays);
    out[court] += days;
    out.open = { court, since, days, overdue: days > SLA_DAYS[court] };
  }
  return out;
}

export interface SlaStats { internal: { open: number; overdue: number; avgDays: number }; vendor: { open: number; overdue: number; avgDays: number } }

// Per court across test cases: how many are waiting now, how many are past SLA, and the average days spent there.
export function slaStats(byCase: TcEvent[][], now: string, holidays = HOLIDAYS): SlaStats {
  const acc = { internal: { open: 0, overdue: 0, sum: 0, n: 0 }, vendor: { open: 0, overdue: 0, sum: 0, n: 0 } };
  for (const ev of byCase) {
    if (!ev.length) continue;
    const t = courtTime(ev, now, holidays);
    for (const c of ['internal', 'vendor'] as const) {
      if (t.visited[c]) { acc[c].sum += t[c]; acc[c].n++; }
    }
    if (t.open) { acc[t.open.court].open++; if (t.open.overdue) acc[t.open.court].overdue++; }
  }
  const avg = (x: { sum: number; n: number }) => (x.n ? Math.round((x.sum / x.n) * 10) / 10 : 0);
  return {
    internal: { open: acc.internal.open, overdue: acc.internal.overdue, avgDays: avg(acc.internal) },
    vendor: { open: acc.vendor.open, overdue: acc.vendor.overdue, avgDays: avg(acc.vendor) },
  };
}
