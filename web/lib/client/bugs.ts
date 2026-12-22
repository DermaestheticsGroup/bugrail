// Local writes for bugs: create, edit, status moves, comments, delete. Each is a few outbox entries; the server has the final say.
import { BUG_FORM } from '../domain/forms';
import { normalizeEmail } from '../domain/auth';
import { suggestDue, type Level } from '../domain/levels';
import { stepsHtmlToText, textToStepsHtml } from '../domain/steps';
import type { Row } from '../db-types';
import { CLOSE_DENIED_MESSAGE, QA_BLOCK_MESSAGE, dueInput, inferPlatform, readExtra, statusRule, type BugExtra } from './bug-model';
import { addEvent, eventWrite, logActivity, newId, softDelete, upsertRow, upsertRows, type Ctx } from './repo';

export interface BugForm {
  test_case_id: string | null; module: string; scenario: string; preconditions: string; test_data: string;
  steps: string; expected_result: string; useTcSteps: boolean; useTcExpected: boolean; tester: string;
  title: string; description: string; actual_result: string; severity: string; priority: string; due_date: string; status_code: string;
  environment: string; build_version: string; platform: string; os: string; browser: string; device: string;
  attachments: string; assignee: string;
}
// Severity starts empty on purpose: the tester has to choose it.
export const emptyBugForm = (tester: string, status: string): BugForm => ({
  test_case_id: null, module: '', scenario: '', preconditions: '', test_data: '', steps: '', expected_result: '', useTcSteps: false, useTcExpected: false,
  tester, title: '', description: '', actual_result: '', severity: '', priority: '', due_date: '', status_code: status,
  environment: '', build_version: '', platform: '', os: '', browser: '', device: '', attachments: '', assignee: '',
});

// A stored bug as the form shows it.
export function bugForm(b: Row): BugForm {
  const x = readExtra(b);
  return {
    test_case_id: text(b.test_case_id) || null, module: text(b.module), scenario: text(x.scenario), preconditions: text(x.preconditions), test_data: text(x.testData),
    steps: stepsHtmlToText(text(b.steps)), expected_result: text(b.expected_result), useTcSteps: !!x.useTcSteps, useTcExpected: !!x.useTcExpected,
    tester: text(b.tester), title: text(b.title), description: text(b.description), actual_result: text(b.actual_result),
    severity: text(b.severity), priority: text(b.priority), due_date: dueInput(x.dueDate), status_code: text(b.status_code), environment: text(b.environment),
    build_version: text(b.build_version), platform: inferPlatform(b), os: text(x.os), browser: text(b.browser), device: text(b.device),
    attachments: text(b.attachments), assignee: text(b.assignee),
  };
}

export class BugFormError extends Error {
  constructor(public errors: Record<string, string>) { super(Object.values(errors)[0] ?? 'Invalid bug'); }
}
export interface StatusChange { note: string; attachment: string }
export interface MoveOpts { isQA: boolean; canClose?: boolean }
export interface SaveOpts extends MoveOpts {
  fileId: string; bugId?: string; form: BugForm;
  // The form as it was opened. A field still equal to it keeps the stored value, which a sync may have changed meanwhile.
  loaded?: BugForm;
  // Only status, priority and due date may change: the user lacks bugreport_update.
  limited?: boolean; change?: StatusChange | null; firstStatus: string;
  // Holds bugreport_priority. Without it priority and due date stay as stored.
  canPriority?: boolean;
}

const ws = async (ctx: Ctx, fileId: string) => (((await ctx.db.get('SELECT workspace_id FROM files WHERE id = ?', fileId)) as Row | undefined)?.workspace_id as string | null) ?? null;
const text = (v: unknown) => (typeof v === 'string' ? v : '');

// Refuses a move the rules do not allow, or one that lacks its note or evidence. The server repeats the permission part.
function checkMove(rows: Row[], to: string, change: StatusChange | null | undefined, o: MoveOpts): void {
  if (!rows.some((b) => b.status_code !== to)) return;
  if (to === 'CLOSED' && o.canClose === false) throw new Error(CLOSE_DENIED_MESSAGE);
  const rule = statusRule(rows, to, o.isQA);
  if (!rule.ok) throw new Error(QA_BLOCK_MESSAGE);
  if (rule.needNote && !change?.note.trim()) throw new Error('Keterangan wajib diisi untuk perubahan status ini.');
  if (rule.needEvidence && !change?.attachment.trim()) throw new Error('Evidence wajib diisi untuk perubahan status ini.');
}

// A status move and its event are one write, so neither is ever sent without the other.
const moveBug = (ctx: Ctx, b: Row, to: string, change: StatusChange | null | undefined, cols: Row = {}): Promise<Row[]> => upsertRows(ctx, [
  { tbl: 'bugs', id: String(b.id), patch: { ...cols, status_code: to } },
  eventWrite(ctx, String(b.id), 'status', { from_status: text(b.status_code), to_status: to, note: change?.note ?? '', attachment: change?.attachment ?? '' }),
]);

// Priority and due date with who set the due date, or what was stored when the user may not change them.
function priorityCols(ctx: Ctx, f: BugForm, prev: Row | undefined, canPriority: boolean | undefined): { priority: string; due: BugExtra } {
  const old = readExtra(prev);
  if (canPriority === false) return { priority: text(prev?.priority), due: 'dueDate' in old ? { dueDate: old.dueDate, dueDateBy: old.dueDateBy } : {} };
  if (f.due_date === dueInput(old.dueDate)) return { priority: f.priority, due: 'dueDate' in old ? { dueDate: old.dueDate, dueDateBy: old.dueDateBy } : {} };
  return { priority: f.priority, due: { dueDate: f.due_date, dueDateBy: f.due_date ? ctx.email : '' } };
}

export async function saveBug(ctx: Ctx, o: SaveOpts): Promise<Row> {
  const creating = !o.bugId;
  const prev = creating ? undefined : ((await ctx.db.get('SELECT * FROM bugs WHERE id = ? AND deleted_at IS NULL', o.bugId)) as Row | undefined);
  if (!creating && !prev) throw new Error('Bug ini sudah tidak ada.');
  const edited = Object.fromEntries(Object.entries(o.form).filter(([k, v]) => v !== o.loaded?.[k as keyof BugForm]));
  const f: BugForm = prev ? { ...bugForm(prev), ...edited } : o.form;
  const wsId = await ws(ctx, o.fileId);
  const { priority, due } = priorityCols(ctx, f, prev, o.canPriority);

  if (o.limited && prev) {
    // Everything but status, priority and due date is left exactly as stored.
    if (f.status_code !== prev.status_code) await changeStatus(ctx, [String(prev.id)], f.status_code, o.change ?? null, o);
    const extra = { ...readExtra(prev), ...due };
    if (priority !== text(prev.priority) || JSON.stringify(extra) !== JSON.stringify(readExtra(prev))) {
      await upsertRow(ctx, 'bugs', String(prev.id), { priority, extra: JSON.stringify(extra) });
      await logActivity(ctx, wsId, 'bugreport_update', `Bug ${text(prev.code) || prev.id} diperbarui (priority ${text(prev.priority) || '-'} → ${priority || '-'})`);
    }
    return (await ctx.db.get('SELECT * FROM bugs WHERE id = ?', prev.id)) as Row;
  }

  const show = BUG_FORM.conditionalFields(f.platform);
  const errors = BUG_FORM.errors({ ...f, actualResult: f.actual_result, expectedResult: f.expected_result }, creating);
  if (Object.keys(errors).length) throw new BugFormError(errors);

  const extra: BugExtra = { ...readExtra(prev), ...due, os: f.os.trim(), scenario: f.scenario.trim(), preconditions: f.preconditions.trim(), testData: f.test_data.trim(), useTcSteps: !!f.test_case_id && f.useTcSteps, useTcExpected: !!f.test_case_id && f.useTcExpected };
  const cols: Row = {
    test_case_id: f.test_case_id, module: f.module.trim(), steps: textToStepsHtml(f.steps), expected_result: f.expected_result.trim(), tester: f.tester.trim(),
    title: f.title.trim(), description: f.description.trim(), actual_result: f.actual_result.trim(), severity: f.severity, priority,
    environment: f.environment, build_version: f.build_version.trim(), platform: f.platform,
    // A new bug does not keep Browser / Device its platform does not use.
    browser: show.browser || !creating ? f.browser.trim() : '', device: show.device || !creating ? f.device.trim() : '',
    attachments: f.attachments.trim(), assignee: f.assignee, extra: JSON.stringify(extra),
  };

  if (creating) {
    const row = await upsertRow(ctx, 'bugs', newId('bug'), { ...cols, file_id: o.fileId, status_code: o.firstStatus, report_date: new Date().toISOString() });
    if (f.assignee) await addEvent(ctx, String(row.id), 'assignment', { assignee: f.assignee, email: ctx.email });
    await logActivity(ctx, wsId, 'bugreport_create', `Bug "${cols.title}" dibuat`);
    return row;
  }

  const id = String(prev!.id);
  const from = text(prev!.status_code);
  const statusMoved = f.status_code !== from;
  if (statusMoved) checkMove([prev!], f.status_code, o.change, o);
  const [row] = statusMoved ? await moveBug(ctx, prev!, f.status_code, o.change, cols) : [await upsertRow(ctx, 'bugs', id, cols)];
  if (normalizeEmail(prev!.assignee) !== normalizeEmail(f.assignee)) await addEvent(ctx, id, 'assignment', { assignee: f.assignee, email: ctx.email });
  await logActivity(ctx, wsId, 'bugreport_update', `Bug ${text(prev!.code) || id} diperbarui${statusMoved ? ` (status ${from} → ${f.status_code}${o.change?.note ? `: ${o.change.note}` : ''})` : ''}`);
  return row;
}

// One status move for one or many bugs (board drop, form, bulk). The rule is checked for all of them before any is written.
export async function changeStatus(ctx: Ctx, ids: string[], toCode: string, change: StatusChange | null, o: MoveOpts): Promise<number> {
  const rows: Row[] = [];
  for (const id of ids) { const r = (await ctx.db.get('SELECT * FROM bugs WHERE id = ? AND deleted_at IS NULL', id)) as Row | undefined; if (r) rows.push(r); }
  const moving = rows.filter((b) => b.status_code !== toCode);
  if (!moving.length) return 0;
  checkMove(moving, toCode, change, o);
  for (const b of moving) await moveBug(ctx, b, toCode, change);
  const first = moving[0];
  await logActivity(ctx, await ws(ctx, String(first.file_id)), 'bugreport_update',
    moving.length === 1 ? `Bug ${text(first.code) || first.id} status diubah dari ${first.status_code} ke ${toCode}${change?.note ? `: ${change.note}` : ''}` : `${moving.length} bug status diubah menjadi ${toCode} (bulk)${change?.note ? `: ${change.note}` : ''}`);
  return moving.length;
}

// With `levels`, a bug that has no due date yet gets the priority's SLA, as choosing it in the form does. (The legacy bulk
// action left it empty, so those bugs never showed as late.) A due date someone already set is kept.
export async function bulkPriority(ctx: Ctx, ids: string[], priority: string, levels: Level[] = []): Promise<number> {
  const changed: Row[] = [];
  for (const id of ids) {
    const b = (await ctx.db.get('SELECT id, code, file_id, priority, report_date, extra FROM bugs WHERE id = ? AND deleted_at IS NULL', id)) as Row | undefined;
    if (!b || b.priority === priority) continue;
    const extra = readExtra(b), due = extra.dueDate ? '' : suggestDue(levels, priority, b.report_date);
    await upsertRow(ctx, 'bugs', id, { priority, ...(due ? { extra: JSON.stringify({ ...extra, dueDate: due, dueDateBy: ctx.email }) } : {}) });
    changed.push(b);
  }
  if (changed.length) {
    await logActivity(ctx, await ws(ctx, String(changed[0].file_id)), 'bugreport_update',
      `${changed.length} bug priority diubah menjadi ${priority} (bulk): ${changed.map((b) => text(b.code) || b.id).join(', ')}`);
  }
  return changed.length;
}

export async function addComment(ctx: Ctx, bugId: string, body: string): Promise<boolean> {
  const t = body.trim();
  if (!t) return false;
  if (!(await ctx.db.get('SELECT 1 AS x FROM bugs WHERE id = ? AND deleted_at IS NULL', bugId))) throw new Error('Bug ini sudah tidak ada.');
  await addEvent(ctx, bugId, 'comment', { text: t });
  return true;
}

// Missing and already-deleted ids are skipped, so the count is what changed and no stray tombstone row is created.
export async function deleteBugs(ctx: Ctx, ids: string[]): Promise<number> {
  let n = 0, last: Row | undefined;
  for (const id of ids) {
    const r = (await ctx.db.get('SELECT code, file_id FROM bugs WHERE id = ? AND deleted_at IS NULL', id)) as Row | undefined;
    if (!r) continue;
    await softDelete(ctx, 'bugs', id);
    last = r; n++;
  }
  if (last) await logActivity(ctx, await ws(ctx, String(last.file_id)), 'bugreport_delete', n === 1 ? `Bug ${text(last.code) || ids[0]} dihapus` : `${n} bug dihapus (bulk)`);
  return n;
}

export async function bugTimeline(ctx: Pick<Ctx, 'db'>, bugId: string): Promise<Row[]> {
  return ctx.db.all("SELECT * FROM bug_events WHERE bug_id = ? ORDER BY at, id", bugId);
}
