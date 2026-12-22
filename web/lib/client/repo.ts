// Local writes: every change stamps a fresh HLC and lands in the outbox through localWriteAll. Screens call these, never the db.
import { TABLES, type SyncedTable } from '../../db/tables';
import type { Clock } from '../hlc';
import type { Db, Row } from '../db-types';
import { localWriteAll } from '../sync/client';
import type { PushRow } from '../sync/server';

export interface Ctx {
  db: Db;
  clock: Clock;
  email: string;
  role?: string;
  // Workspaces the user belongs to. Activity is logged under one of them: the server refuses a log row for a workspace the author is not in.
  memberOf?: string[];
  // Called after each write (the engine schedules a push). Optional so tests and scripts can write without an engine.
  afterWrite?: () => void;
  // Returns a reason when writes are not allowed right now (device clock too far off); throws before touching the db.
  writeBlock?: () => string | null;
}

export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Insert or update one row. `patch` holds only the fields being changed. A status column in the patch also advances status_hlc,
// so a status move and a description edit made on different devices both survive (the per-column clocks in lww.ts).
export const upsertRow = async (ctx: Ctx, tbl: SyncedTable, id: string, patch: Row): Promise<Row> => (await upsertRows(ctx, [{ tbl, id, patch }]))[0];

export interface RowWrite { tbl: SyncedTable; id: string; patch: Row }
// The same for several rows that belong together: all are written, or none.
export async function upsertRows(ctx: Ctx, writes: RowWrite[]): Promise<Row[]> {
  const blocked = ctx.writeBlock?.();
  if (blocked) throw new Error(blocked);
  const rows: PushRow[] = [];
  for (const { tbl, id, patch } of writes) {
    const def = TABLES[tbl];
    const existing = (await ctx.db.get(`SELECT * FROM ${tbl} WHERE id = ?`, id)) as Row | undefined;
    const row: Row = { ...(existing ?? {}), ...patch, id };
    if (def.kind !== 'insert-only') {
      row.hlc = ctx.clock.now();
      if (def.kind === 'lww+status' && (!existing?.status_hlc || def.statusCols.some((c) => c in patch))) row.status_hlc = ctx.clock.now();
      row.updated_by = ctx.email;
    }
    rows.push({ tbl, row });
  }
  await localWriteAll(ctx.db, rows);
  ctx.afterWrite?.();
  return rows.map((r) => r.row);
}

// Tombstone, never DELETE: other devices learn about it through the merge.
export const softDelete = (ctx: Ctx, tbl: SyncedTable, id: string) => upsertRow(ctx, tbl, id, { deleted_at: new Date().toISOString() });

// bug_events are insert-only: a new comment, assignment or status entry is a new row.
// The id is the device's monotonic HLC, so events written in the same millisecond still sort in the order they were written.
export const eventWrite = (ctx: Ctx, bugId: string, kind: 'comment' | 'status' | 'assignment', fields: Row): RowWrite =>
  ({ tbl: 'bug_events', id: `ev-${ctx.clock.now()}`, patch: { bug_id: bugId, kind, at: new Date().toISOString(), email: ctx.email, ...fields } });
export const addEvent = async (...a: Parameters<typeof eventWrite>): Promise<Row> => (await upsertRows(a[0], [eventWrite(...a)]))[0];

// tc_events are insert-only too: a run (vendor submits a result) or a review (internal decision). The server stamps server_at.
export const addTcEvent = (ctx: Ctx, testcaseId: string, kind: 'run' | 'review', fields: Row) =>
  upsertRow(ctx, 'tc_events', `te-${ctx.clock.now()}`, { testcase_id: testcaseId, kind, at: new Date().toISOString(), email: ctx.email, ...fields });

export const createFile = (ctx: Ctx, workspaceId: string | null, name: string) =>
  upsertRow(ctx, 'files', newId('file'), { name, workspace_id: workspaceId, created_by: ctx.email, created_at: new Date().toISOString() });

// New rows start with a null code: the server assigns it on the next push.
export const createBug = (ctx: Ctx, fileId: string, fields: Row) =>
  upsertRow(ctx, 'bugs', newId('bug'), {
    file_id: fileId, status_code: 'OPEN', report_date: new Date().toISOString(), tester: ctx.email, ...fields,
  });

export const createTestcase = (ctx: Ctx, fileId: string, fields: Row) =>
  upsertRow(ctx, 'testcases', newId('tc'), {
    file_id: fileId, status: 'Open', created_by: ctx.email, created_at: new Date().toISOString(), ...fields,
  });

// Live (non-tombstoned) rows for a screen.
export const liveRows = (db: Db, tbl: SyncedTable, where = '1', ...params: unknown[]): Promise<Row[]> =>
  db.all(`SELECT * FROM ${tbl} WHERE deleted_at IS NULL AND (${where}) ORDER BY rowid`, ...params);

// Activity log rows are insert-only and the server only accepts the author's own email in a workspace they belong to.
// `evidence` is kept when a test case's evidence changed, so the log can show the old and the new link.
export const logActivity = (ctx: Ctx, workspaceId: string | null, action: string, label: string, evidence?: { from: string; to: string }) =>
  upsertRow(ctx, 'activity_log', newId('log'), {
    ts: new Date().toISOString(), actor_email: ctx.email, actor_role: ctx.role ?? '',
    // The file's workspace when the user belongs to it, else their own first one (a vendor editing a shared file).
    workspace_id: ctx.memberOf && !(workspaceId && ctx.memberOf.includes(workspaceId)) ? ctx.memberOf[0] ?? null : workspaceId,
    action, label, evidence: evidence && evidence.from !== evidence.to ? JSON.stringify(evidence) : null,
  });
