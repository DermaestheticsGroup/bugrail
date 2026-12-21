/* Bug status rules, by status code (Master Status). Dev flow OPEN / IN_PROGRESS /
   RETEST moves without a note, except into RETEST (say what to check). QA (permission
   bugreport_statusQA) may only take a bug out of RETEST, to OPEN/BLOCKED/RESOLVED/CLOSED/REJECTED,
   always with a note. Any other move needs a note. */
export function statusTransitionRule(from: string, to: string, isQA: boolean): { ok: boolean; needNote: boolean } {
  const DEV_FLOW = ['OPEN', 'IN_PROGRESS', 'RETEST'];
  const QA_TARGETS = ['OPEN', 'BLOCKED', 'RESOLVED', 'CLOSED', 'REJECTED'];
  if (isQA) return { ok: from === 'RETEST' && QA_TARGETS.includes(to), needNote: true };
  return { ok: true, needNote: to === 'RETEST' || !(DEV_FLOW.includes(from) && DEV_FLOW.includes(to)) };
}
// Moves that also need an attachment (the evidence): anyone closing, QA sending back or rejecting, anyone handing over for retest.
export const needsEvidence = (from: string, to: string, isQA: boolean): boolean =>
  to === 'CLOSED' || (isQA && (to === 'OPEN' || to === 'REJECTED')) || (to === 'RETEST' && ['OPEN', 'IN_PROGRESS', 'RESOLVED'].includes(from));

type ResolvedBug = { status?: string; reportDate?: string; activity?: { to?: string; at: string }[] };

/* Dev team metric: hours from reported to CLOSED, from the status-change log. Only
   CLOSED bugs with a logged "-> CLOSED" move count; bugs without activity are skipped. */
export function computeBugResolutionStats(bugs?: ResolvedBug[] | null): { resolvedCount: number; avgHours: number } {
  const durations: number[] = [];
  (bugs || []).forEach(b => {
    if (b.status !== 'CLOSED' || !b.reportDate) return;
    const closed = (b.activity || []).filter(a => a.to === 'CLOSED');
    if (!closed.length) return;
    const ms = new Date(closed[closed.length - 1].at).getTime() - new Date(b.reportDate).getTime();
    if (ms > 0) durations.push(ms);
  });
  const avgHours = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length / 3600000 : 0;
  return { resolvedCount: durations.length, avgHours };
}

export interface StatusDef { code: string; name: string; color: string | null; order: number }

// Mirrors BugReportModule.DEFAULT_STATUS_MASTER: used when the master list is empty (a fresh install).
export const DEFAULT_STATUS_MASTER: StatusDef[] = [
  { code: 'OPEN', name: 'Open', color: '#2563EB', order: 1 },
  { code: 'IN_PROGRESS', name: 'In Progress', color: '#F59E0B', order: 2 },
  { code: 'RETEST', name: 'Retest', color: '#06B6D4', order: 3 },
  { code: 'RESOLVED', name: 'Resolved', color: '#22C55E', order: 4 },
  { code: 'CLOSED', name: 'Closed', color: '#6B7280', order: 5 },
  { code: 'REJECTED', name: 'Rejected', color: '#EF4444', order: 6 },
];
