// Ported from qa-app/js/notifications.js (NotifCalc only). Bug statuses are codes; test case status 'Open' keeps its name.
// Rows come from the DB layer as loose records until Phase 3 types them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

// Login name shown in lists: the part before "@". The full address stays in the data (and in tooltips).
export const userName = (email: unknown): string => String(email ?? '').split('@')[0];

export interface NotifEvent { at: string; icon: string; head: string; text: string; note?: string; reject?: boolean; target: { type: 'bug' | 'testcase'; id: string; fileId: string } }
export interface NotifReminder { fileId: string; count: number; at: string }
interface Input {
  bugs?: Rec[];
  // Test cases with `approval` { result, by, at, note } and `executedBy` when someone has decided on them.
  testcases?: Rec[];
  me?: string; canBug?: boolean; canTc?: boolean;
  statusName?: (code: string) => string;
  overdueAt?: (b: Rec) => string; // ISO due time when the bug is past it and unfinished, else ''
  isHigh?: (b: Rec) => boolean; // the top priority levels
  approvalOn?: (t: Rec) => boolean;
  now?: number;
}

const WIB_MS = 7 * 3600_000;
// 00:00 today, WIB, as a UTC timestamp.
const startOfToday = (now: number) => new Date(Math.floor((now + WIB_MS) / 86_400_000) * 86_400_000 - WIB_MS).toISOString();

export const NotifCalc = {
  LIMIT: 50,
  FIXED: ['RESOLVED', 'CLOSED'],
  REOPENED: ['REOPENED', 'RETEST'],

  /* Only what concerns `me`, never my own action. A reminder is dated at its newest item, or today's 00:00 once that is
     older, so it reads as new again once a day (and when an item joins), not on every bell open. */
  build({ bugs = [], testcases = [], me, canBug = true, canTc = true, statusName = (c) => c, overdueAt = () => '', isHigh = () => false, approvalOn = () => true, now = Date.now() }: Input): { events: NotifEvent[]; reminders: NotifReminder[] } {
    const norm = (e: unknown) => String(e || '').trim().toLowerCase();
    const meNorm = norm(me);
    const events: NotifEvent[] = [];
    if (!meNorm) return { events, reminders: [] };

    if (canBug) bugs.forEach((b: Rec) => {
      const target = { type: 'bug' as const, id: b.id, fileId: b.fileId };
      const code = b.code || b.id; // display number (see bugCode)
      const title = b.title ? `: ${b.title}` : '';
      let assignedAt = '';
      (b.assignments || []).forEach((a: Rec) => {
        if (norm(a.to) !== meNorm || norm(a.by) === meNorm) return;
        assignedAt = a.at;
        const isNew = b.reportDate && Math.abs(new Date(a.at).getTime() - new Date(b.reportDate).getTime()) < 60000;
        events.push(isNew
          ? { at: a.at, icon: '🐞', target, head: 'Bug Baru', text: `Bug ${code} baru telah dilaporkan dan ditugaskan kepada Anda oleh ${userName(a.by)}${title}` }
          : { at: a.at, icon: '👤', target, head: 'Bug Ditugaskan', text: `Bug ${code} telah ditugaskan kepada Anda oleh ${userName(a.by)}${title}` });
      });
      const finished = [...this.FIXED, 'REJECTED'].includes(b.status);
      if (assignedAt && norm(b.assignee) === meNorm && !finished && isHigh(b)) {
        events.push({ at: assignedAt, icon: '🔥', target, head: 'Bug Prioritas Tinggi', text: `Bug ${code} memiliki prioritas ${b.priority}${title}` });
      }
      if (norm(b.tester) !== meNorm && norm(b.assignee) !== meNorm) return;
      const due = overdueAt(b); // dated at the due time, so it shows as new once the deadline passes
      if (due) events.push({ at: due, icon: '⏰', target, head: 'Bug Lewat SLA', text: `Bug ${code} sudah lewat SLA dan belum selesai${title}` });
      (b.activity || []).forEach((a: Rec) => {
        if (norm(a.email) === meNorm) return;
        const by = a.email ? ` oleh ${userName(a.email)}` : '';
        const to = statusName(a.to);
        events.push(this.FIXED.includes(a.to)
          ? { at: a.at, icon: '✅', target, note: a.note || '', head: 'Bug Selesai', text: `Bug ${code} telah ditandai sebagai ${to}${by}${title}` }
          : { at: a.at, icon: this.REOPENED.includes(a.to) ? '🔁' : '🔄', target, note: a.note || '', head: 'Bug Diubah', text: `Bug ${code} statusnya berubah menjadi ${to}${by}${title}` });
      });
    });

    // The decision on a test case goes to whoever ran it.
    const DECIDED: Record<string, [string, string, string]> = {
      approved: ['✅', 'Test Case Approved', 'di-approve'], rejected: ['❌', 'Test Case Rejected', 'di-reject'], returned: ['↩️', 'Test Case Dikembalikan', 'dikembalikan'],
    };
    if (canTc) testcases.forEach((t) => {
      const a = t.approval;
      const d = a && DECIDED[a.result];
      if (!d || norm(t.executedBy) !== meNorm || norm(a.by) === meNorm || !approvalOn(t)) return;
      events.push({ at: a.at, icon: d[0], head: d[1], reject: a.result !== 'approved', note: a.note || '', target: { type: 'testcase', id: t.id, fileId: t.fileId },
        text: `Test Case ${t.code || t.id} telah ${d[2]} oleh ${userName(a.by)}${t.testCase ? `: ${t.testCase}` : ''}` });
    });

    events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    // Reminder for whoever created / uploaded (imported) the test cases: one
    // line per file that still has Open (not run) test cases — not one per test case.
    const byFile = new Map<string, { count: number; newest: string }>();
    if (canTc) testcases.forEach((t) => {
      if (t.status !== 'Open' || norm(t.createdBy) !== meNorm) return;
      const r = byFile.get(t.fileId || '') ?? { count: 0, newest: '' };
      r.count++;
      if (t.createdAt && t.createdAt > r.newest) r.newest = t.createdAt;
      byFile.set(t.fileId || '', r);
    });
    const today = startOfToday(now);
    const reminders = [...byFile].map(([fileId, r]) => ({ fileId, count: r.count, at: r.newest > today ? r.newest : today })).sort((a, b) => b.count - a.count);

    return { events: events.slice(0, this.LIMIT), reminders };
  }
};
