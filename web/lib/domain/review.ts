// Test case review: who has the ball, derived from the insert-only tc_events log (never stored as a field).
// A run is the vendor submitting a result; a review is internal QA's decision on it. "Returned" puts the ball back
// with the vendor with a reason, so missing evidence or a thin test case is on record instead of in a chat thread.

export type Decision = 'approved' | 'returned' | 'rejected';
export type Court = 'vendor' | 'internal' | 'done';
export type ReviewState = 'not_run' | 'awaiting_review' | 'returned' | 'resubmitted' | 'approved' | 'rejected';

export const DECISIONS: Decision[] = ['approved', 'returned', 'rejected'];

// Why the ball goes back to the vendor. Tika signs off this list; keep codes stable, labels may change.
export const RETURN_REASONS: { code: string; label: string }[] = [
  { code: 'evidence_missing', label: 'Evidence tidak ada' },
  { code: 'evidence_invalid', label: 'Evidence tidak sesuai / tidak terbaca' },
  { code: 'tc_incomplete', label: 'Test case kurang (langkah / data / expected tidak lengkap)' },
  { code: 'coverage_shallow', label: 'Cakupan dangkal (mis. hanya validasi, tanpa kalkulasi / jurnal)' },
  { code: 'result_wrong', label: 'Hasil tidak sesuai expected' },
  { code: 'env_blocked', label: 'Environment / data uji tidak siap' },
];
export const isReason = (v: unknown): boolean => RETURN_REASONS.some((r) => r.code === v);

export interface TcEvent {
  id: string; testcase_id: string; kind: 'run' | 'review'; at: string; server_at?: string | null; email: string;
  status?: string | null; evidence?: string | null; decision?: string | null; reason?: string | null; note?: string | null;
}

export interface ReviewView {
  state: ReviewState; court: Court;
  lastRun: TcEvent | null; lastReview: TcEvent | null;
  // When the ball entered its current court; SLA clocks start here.
  since: string | null;
}

// The server clock when known, else the device clock.
export const eventTime = (e: Pick<TcEvent, 'at' | 'server_at'>): string => e.server_at || e.at;

const byTime = (a: TcEvent, b: TcEvent) => eventTime(a).localeCompare(eventTime(b)) || a.id.localeCompare(b.id);

/* Validation rules for a review decision. Returned and rejected need a reason code; returned may be given on any
   test case (no run, no evidence) because "nothing was submitted" is exactly what it records. Approve needs a run. */
export function reviewError(d: { decision: string; reason?: string | null; note?: string | null }, hasRun: boolean): string | null {
  if (!DECISIONS.includes(d.decision as Decision)) return 'unknown decision';
  if (d.decision === 'approved') return hasRun ? null : 'nothing to approve: no run submitted';
  if (!isReason(d.reason)) return 'a reason code is required';
  if (d.decision === 'rejected' && !String(d.note ?? '').trim()) return 'a note is required to reject';
  return null;
}

export function deriveReview(events: TcEvent[]): ReviewView {
  const ev = events.slice().sort(byTime);
  const runs = ev.filter((e) => e.kind === 'run');
  const reviews = ev.filter((e) => e.kind === 'review');
  const lastRun = runs.at(-1) ?? null;
  const lastReview = reviews.at(-1) ?? null;
  const t = (e: TcEvent | null) => (e ? eventTime(e) : '');
  // A run after the last review is a resubmission: the old decision no longer judges the current evidence.
  const runAfterReview = lastRun && (!lastReview || t(lastRun) > t(lastReview));

  if (runAfterReview || !lastReview) {
    if (!lastRun || lastRun.status === 'Open') return { state: 'not_run', court: 'vendor', lastRun, lastReview, since: null };
  }
  if (!lastReview) {
    return { state: 'awaiting_review', court: 'internal', lastRun, lastReview, since: t(lastRun) };
  }
  if (runAfterReview) return { state: 'resubmitted', court: 'internal', lastRun, lastReview, since: t(lastRun) };
  if (lastReview.decision === 'approved') return { state: 'approved', court: 'done', lastRun, lastReview, since: t(lastReview) };
  if (lastReview.decision === 'rejected') return { state: 'rejected', court: 'vendor', lastRun, lastReview, since: t(lastReview) };
  return { state: 'returned', court: 'vendor', lastRun, lastReview, since: t(lastReview) };
}

export const STATE_LABEL: Record<ReviewState, string> = {
  not_run: 'Belum dijalankan', awaiting_review: 'Menunggu validasi', returned: 'Dikembalikan ke vendor',
  resubmitted: 'Dikirim ulang, menunggu validasi', approved: 'Approved', rejected: 'Rejected',
};
export const COURT_LABEL: Record<Court, string> = { vendor: 'Vendor', internal: 'Internal QA', done: 'Selesai' };
