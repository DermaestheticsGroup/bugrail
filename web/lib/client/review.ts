// Local writes for test case reviews. The decision is a new tc_events row; nothing on the test case row changes,
// so a later run (resubmission) never silently keeps or loses an earlier decision.
import type { Row } from '../db-types';
import { deriveReview, reviewError, type Decision, type TcEvent } from '../domain/review';
import { addTcEvent, logActivity, type Ctx } from './repo';

export async function tcEvents(ctx: Pick<Ctx, 'db'>, testcaseId: string): Promise<TcEvent[]> {
  return (await ctx.db.all('SELECT * FROM tc_events WHERE testcase_id = ? ORDER BY at, id', testcaseId)) as unknown as TcEvent[];
}

export async function reviewTestcase(ctx: Ctx, ids: string[], d: { decision: Decision; reason?: string; note?: string }): Promise<number> {
  const todo: { id: string; tc: Row; view: ReturnType<typeof deriveReview> }[] = [];
  for (const id of ids) {
    const tc = (await ctx.db.get('SELECT id, code, file_id FROM testcases WHERE id = ? AND deleted_at IS NULL', id)) as Row | undefined;
    if (!tc) continue;
    const view = deriveReview(await tcEvents(ctx, id));
    const err = reviewError(d, !!view.lastRun && view.lastRun.status !== 'Open');
    if (err) throw new Error(`${tc.code ?? id}: ${err}`);
    todo.push({ id, tc, view });
  }
  let n = 0, last: Row | undefined;
  for (const { id, tc, view } of todo) {
    await addTcEvent(ctx, id, 'review', {
      decision: d.decision, reason: d.decision === 'approved' ? null : d.reason, note: (d.note ?? '').trim(),
      // The evidence this decision judged, so a later change of evidence is visible as a resubmission.
      evidence: view.lastRun?.evidence ?? '',
    });
    last = tc; n++;
  }
  if (last) {
    const ws = ((await ctx.db.get('SELECT workspace_id FROM files WHERE id = ?', last.file_id)) as Row | undefined)?.workspace_id as string | null ?? null;
    const what = d.decision === 'approved' ? 'di-approve' : d.decision === 'returned' ? `dikembalikan ke vendor (${d.reason})` : `di-reject (${d.reason})`;
    await logActivity(ctx, ws, 'testcase_review', n === 1 ? `Test Case ${last.code ?? last.id} ${what}` : `${n} test case ${what} (bulk)`);
  }
  return n;
}
