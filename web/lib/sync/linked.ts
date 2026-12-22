/* A bug moved to Resolved or Closed passes its linked test case, once no other bug on that test case is still open.
   The attachment given with the move is the proof of the fix: it becomes the test case's evidence (a Closed attachment
   replaces it even when the case already passed). While another bug is open, neither status nor evidence changes.
   Without an attachment the test case stays exactly as it is: its old evidence usually shows the failure.
   Decided on the server because whoever moves the bug often may not edit test cases, and because two devices closing two bugs of one case must agree on who was last. */
import type { Row, Tx } from '../db-types';
import { wibToday } from '../domain/metrics';

const text = (v: unknown) => (typeof v === 'string' ? v : '');

// `event` is a bug_events status row that was just stored, for a bug the same push moved. `visible` is the author's file
// visibility, as for direct test case writes. Returns the new last server_seq.
export async function passLinkedTestCase(tx: Tx, event: Row, author: { email: string; role: string }, visible: (fileId: unknown) => Promise<boolean>, seq: number, now = Date.now()): Promise<number> {
  if (event.kind !== 'status' || (event.to_status !== 'RESOLVED' && event.to_status !== 'CLOSED')) return seq;
  const proof = text(event.attachment).trim();
  if (!proof) return seq;
  const bug = await tx.get('SELECT id, code, test_case_id, status_code FROM bugs WHERE id = ? AND deleted_at IS NULL', event.bug_id);
  if (!bug?.test_case_id || bug.status_code !== event.to_status) return seq; // the move lost to a newer one
  const tc = await tx.get('SELECT t.*, f.workspace_id AS ws FROM testcases t JOIN files f ON f.id = t.file_id WHERE t.id = ? AND t.deleted_at IS NULL', bug.test_case_id);
  if (!tc || !(await visible(tc.file_id))) return seq;

  const open = await tx.get("SELECT 1 AS x FROM bugs WHERE test_case_id = ? AND deleted_at IS NULL AND COALESCE(status_code, '') NOT IN ('RESOLVED', 'CLOSED', 'REJECTED') LIMIT 1", tc.id);
  if (open) return seq;
  const old = text(tc.evidence);
  const passes = tc.status !== 'Passed';
  const evidence = passes || event.to_status === 'CLOSED' ? proof : old;
  if (!passes && evidence === old) return seq;

  const at = new Date(now).toISOString();
  // Later than the row's own clocks, so this write wins like any newer edit would.
  const past = Math.max(...[tc.hlc, tc.status_hlc].map((h) => Number(text(h).slice(0, 15)) || 0));
  const hlc = `${String(Math.max(now, past + 1)).padStart(15, '0')}-00000-server`;
  const set: Row = { evidence, hlc, updated_by: author.email, server_seq: ++seq, ...(passes ? { status: 'Passed', status_hlc: hlc, execution_date: wibToday(now) } : {}) };
  await tx.run(`UPDATE testcases SET ${Object.keys(set).map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(set), tc.id);

  // The run belongs in the history the review and the reports read. `auto:` marks it as not typed by a person.
  if (passes) {
    await tx.run('INSERT INTO tc_events (id, testcase_id, kind, at, server_at, email, status, evidence, server_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      `auto:${event.id}`, tc.id, 'run', at, at, author.email, 'Passed', evidence, ++seq);
  }
  const why = `otomatis, bug ${text(bug.code) || bug.id} ${event.to_status === 'CLOSED' ? 'Closed' : 'Resolved'}`;
  await tx.run('INSERT INTO activity_log (id, ts, actor_email, actor_role, workspace_id, action, label, evidence, server_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    `auto:${event.id}`, at, author.email, author.role, tc.ws, 'testcase_update',
    `Test Case ${text(tc.code) || tc.id} ${passes ? `status diubah dari ${tc.status} ke Passed` : 'evidence diubah'} (${why})`,
    evidence === old ? null : JSON.stringify({ from: old, to: evidence }), ++seq);
  return seq;
}
