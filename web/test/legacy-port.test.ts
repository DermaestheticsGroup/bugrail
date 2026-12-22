// Behaviour ported from the legacy app after the first cutover plan: SLA levels, close permission, priority lock, linked test
// cases, review switch, roles, bell position, Report QA, QA report and bug import.
import { beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { connect } from '@tursodatabase/database';
import * as XLSX from 'xlsx';
import { applyMigrations } from '../db/migrate';
import { createClock } from '../lib/hlc';
import * as A from '../lib/server/admin';
import { adminJson } from '../lib/server/admin-http';
import { buildConfig, markNotifSeen } from '../lib/server/config';
import { pullAll } from '../lib/sync/client';
import { push, pull } from '../lib/sync/server';
import { USERS, seedUsers } from '../lib/sync/users';
import { approvalCounts, toDomain } from '../lib/client/analytics';
import { bugTemplate, importBugs, parseBugSheets, planBugImport, type BugImportCtx } from '../lib/client/bug-import';
import { bulkPriority } from '../lib/client/bugs';
import { readExtra } from '../lib/client/bug-model';
import { exportFileName, linkCells, makeBackup, parseBackup, restoreBackup } from '../lib/client/io';
import { deleteLevel, saveLevel } from '../lib/client/levels';
import { createFile, type Ctx } from '../lib/client/repo';
import { DEFAULT_LEVELS, dueAt, isOverdue, levelList, suggestDue } from '../lib/domain/levels';
import { DEFAULT_STATUS_MASTER } from '../lib/domain/status';
import { ReportCalc } from '../lib/domain/report';
import { buildQa, parseLabel, plainText, summaryLines, tableData, work } from '../lib/domain/reportqa';
import type { Db, Row } from '../lib/db-types';

const h = (ms: number, n = 0) => `${String(ms).padStart(15, '0')}-${String(n).padStart(5, '0')}-a`;
const mem = async (kind: 'server' | 'local') => { const d = (await connect(':memory:')) as unknown as Db; await applyMigrations(d, kind); return d; };

describe('server rules', () => {
  let db: Db;
  const send = async (u: (typeof USERS)[keyof typeof USERS], ...rows: { tbl: string; row: Row }[]) => push(db, u, rows);
  const bug = (id: string, over: Row = {}): Row => ({ id, file_id: 'fa', title: id, module: 'Login', status_code: 'RETEST', status_hlc: h(1), hlc: h(1), ...over });
  const status = (id: string, bugId: string, to: string, email: string, attachment = ''): Row => ({ id, bug_id: bugId, kind: 'status', at: '2026-01-01T00:00:00.000Z', email, from_status: 'RETEST', to_status: to, note: 'ok', attachment });
  beforeEach(async () => {
    db = await mem('server');
    await seedUsers(db);
    for (const w of ['ws-a', 'ws-b']) await db.run('INSERT OR IGNORE INTO workspaces (id, name) VALUES (?, ?)', w, w);
    await send(USERS.admin, { tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-a', hlc: h(1) } },
      { tbl: 'testcases', row: { id: 't1', file_id: 'fa', module: 'Login', scenario: 's', status: 'Failed', evidence: 'http://old', status_hlc: h(1), hlc: h(1) } },
      { tbl: 'bugs', row: bug('b1', { test_case_id: 't1' }) }, { tbl: 'bugs', row: bug('b2', { test_case_id: 't1' }) });
  });

  test('closing needs bugreport_close; a role without it is refused', async () => {
    await db.run("INSERT INTO secrets (key, value) VALUES ('role_permissions', ?)", JSON.stringify({ qa_internal: { bugreport_read: true, bugreport_update: true, bugreport_statusQA: true } }));
    const r = await send(USERS.alice, { tbl: 'bugs', row: bug('b1', { test_case_id: 't1', status_code: 'CLOSED', status_hlc: h(5), hlc: h(5) }) });
    expect(r.rejected[0].reason).toBe('not allowed: bugreport_close');
  });

  test('priority and due date from someone without the permission are kept as stored, and the rest is saved', async () => {
    await send(USERS.admin, { tbl: 'bugs', row: bug('b1', { test_case_id: 't1', priority: 'High', extra: '{"dueDate":"2026-01-05T10:00","dueDateBy":"pm"}', hlc: h(3) }) });
    const r = await send(USERS.alice, { tbl: 'bugs', row: bug('b1', { test_case_id: 't1', title: 'renamed', priority: 'Low', extra: '{"os":"macOS","dueDate":"2030-01-01T10:00"}', hlc: h(6) }) });
    expect(r.rejected).toEqual([]);
    const b = await db.get("SELECT * FROM bugs WHERE id = 'b1'");
    expect([b.title, b.priority]).toEqual(['renamed', 'High']);
    expect(readExtra(b)).toMatchObject({ os: 'macOS', dueDate: '2026-01-05T10:00' });
  });

  test('a linked test case passes only when its last open bug is closed, with the attachment as evidence', async () => {
    const me = USERS.alice;
    const close = (id: string, at: number, link: string) => send(me, { tbl: 'bugs', row: bug(id, { test_case_id: 't1', status_code: 'CLOSED', status_hlc: h(at), hlc: h(at) }) }, { tbl: 'bug_events', row: status(`e-${id}`, id, 'CLOSED', me.email, link) });
    await close('b1', 5, '');
    expect((await db.get("SELECT status FROM testcases WHERE id = 't1'")).status).toBe('Failed'); // b2 is still open
    await close('b2', 6, 'http://proof');
    const tc = await db.get("SELECT status, evidence FROM testcases WHERE id = 't1'");
    expect([tc.status, tc.evidence]).toEqual(['Passed', 'http://proof']);
    expect(Number((await db.get("SELECT count(*) AS n FROM tc_events WHERE testcase_id = 't1' AND kind = 'run'")).n)).toBe(1);
    // the same push again adds nothing
    await close('b2', 6, 'http://proof');
    expect(Number((await db.get("SELECT count(*) AS n FROM tc_events WHERE testcase_id = 't1'")).n)).toBe(1);
    // and the change reaches the device on its next pull
    const dev = await mem('local');
    await pullAll(dev, { push: (r) => push(db, me, r), pull: (s, a, v) => pull(db, me, s, a, v) });
    expect((await dev.get("SELECT status FROM testcases WHERE id = 't1'")).status).toBe('Passed');
  });

  type U = (typeof USERS)[keyof typeof USERS];
  const roleCan = (perms: Record<string, boolean>) => db.run("INSERT INTO secrets (key, value) VALUES ('role_permissions', ?)", JSON.stringify({ qa_internal: perms }));
  const tcState = async (id: string) => { const r = await db.get('SELECT status, evidence, hlc FROM testcases WHERE id = ?', id); return [r.status, r.evidence, r.hlc]; };
  const bugStatus = async (id: string) => (await db.get('SELECT status_code FROM bugs WHERE id = ?', id)).status_code;
  const autoRows = async () => Number((await db.get('SELECT (SELECT count(*) FROM tc_events) + (SELECT count(*) FROM activity_log) AS n')).n);
  const failedCase = (id: string, file: string): { tbl: string; row: Row } => ({ tbl: 'testcases', row: { id, file_id: file, module: 'Pay', scenario: 's', status: 'Failed', evidence: 'http://failure', status_hlc: h(1), hlc: h(1) } });
  const moveTo = (u: U, id: string, tc: string, to: string, link: string) =>
    send(u, { tbl: 'bugs', row: bug(id, { test_case_id: tc, status_code: to, status_hlc: h(5), hlc: h(5) }) }, { tbl: 'bug_events', row: status(`e-${id}`, id, to, u.email, link) });

  test('a bug resolved without an attachment leaves a Failed test case and its old evidence alone', async () => {
    await send(USERS.admin, failedCase('t2', 'fa'), { tbl: 'bugs', row: bug('b3', { test_case_id: 't2' }) });
    const before = await tcState('t2');
    expect((await moveTo(USERS.alice, 'b3', 't2', 'RESOLVED', '')).rejected).toEqual([]);
    expect(await bugStatus('b3')).toBe('RESOLVED');
    expect(await tcState('t2')).toEqual(before);
    expect(await autoRows()).toBe(0);
  });

  test('closing one bug with an attachment while another is open changes neither the status nor the evidence', async () => {
    const before = await tcState('t1');
    expect((await moveTo(USERS.alice, 'b1', 't1', 'CLOSED', 'http://proof-b1')).rejected).toEqual([]);
    expect(await bugStatus('b1')).toBe('CLOSED');
    expect(await tcState('t1')).toEqual(before);
    expect(await autoRows()).toBe(0);
    await moveTo(USERS.alice, 'b2', 't1', 'CLOSED', 'http://proof-b2');
    expect((await tcState('t1')).slice(0, 2)).toEqual(['Passed', 'http://proof-b2']);
  });

  test('closing a bug linked to a test case the author cannot see closes only the bug; a share makes it visible', async () => {
    await send(USERS.admin, { tbl: 'files', row: { id: 'fb', name: 'fb', workspace_id: 'ws-b', hlc: h(1) } }, failedCase('foreign', 'fb'),
      { tbl: 'bugs', row: bug('b3') }, { tbl: 'bugs', row: bug('b4') });
    const before = await tcState('foreign');
    expect((await moveTo(USERS.alice, 'b3', 'foreign', 'CLOSED', 'http://proof')).rejected).toEqual([]);
    expect(await bugStatus('b3')).toBe('CLOSED');
    expect(await tcState('foreign')).toEqual(before);
    expect(await autoRows()).toBe(0);
    await send(USERS.admin, { tbl: 'file_shares', row: { id: 'fb:ws-a', file_id: 'fb', workspace_id: 'ws-a', hlc: h(2) } });
    await moveTo(USERS.alice, 'b4', 'foreign', 'CLOSED', 'http://proof');
    expect((await tcState('foreign')).slice(0, 2)).toEqual(['Passed', 'http://proof']);
  });

  test('a status event for a bug that was already closed does not touch the test case', async () => {
    await send(USERS.admin, failedCase('t2', 'fa'), { tbl: 'bugs', row: bug('b3', { test_case_id: 't2' }) });
    await moveTo(USERS.alice, 'b3', 't2', 'CLOSED', 'http://proof');
    const before = await tcState('t2'), rows = await autoRows();
    expect(before.slice(0, 2)).toEqual(['Passed', 'http://proof']);
    const closed = (await db.get("SELECT * FROM bugs WHERE id = 'b3'")) as Row;
    const r = await send(USERS.alice, { tbl: 'bug_events', row: status('fake', 'b3', 'CLOSED', USERS.alice.email, 'http://fake') },
      { tbl: 'bugs', row: { ...closed, title: 'renamed', hlc: h(7) } });
    expect(r.rejected).toEqual([]);
    expect(await tcState('t2')).toEqual(before);
    expect(await autoRows()).toBe(rows);
  });

  test('closing passes the linked test case for someone without testcase_update', async () => {
    await roleCan({ bugreport_read: true, bugreport_update: true, bugreport_statusQA: true, bugreport_close: true });
    await moveTo(USERS.alice, 'b1', 't1', 'CLOSED', 'http://one');
    await moveTo(USERS.alice, 'b2', 't1', 'CLOSED', 'http://two');
    expect((await tcState('t1')).slice(0, 2)).toEqual(['Passed', 'http://two']);
  });

  test('with `master` but not admin: a level can be added and its order and SLA changed, not renamed or deleted', async () => {
    const lv = (id: string, name: string, at: number, over: Row = {}): Row => ({ id, kind: id.split(':')[0], name, sla_hours: 72, sort_order: 2, hlc: h(at), ...over });
    const one = async (u: U, row: Row) => (await send(u, { tbl: 'bug_levels', row })).rejected.map((x) => x.reason);
    const no = ['only admin can rename or delete a level'];
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 1))).toEqual(['not allowed: master']);
    await roleCan({ master: true });
    expect(await one(USERS.alice, lv('priority:HIGH', 'Tinggi', 1))).toEqual(no); // never saved, so High is a default
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 2))).toEqual([]);
    expect(await one(USERS.alice, lv('priority:P5', 'P5', 2))).toEqual([]);
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 3, { sla_hours: 10, sort_order: 7 }))).toEqual([]);
    expect(await one(USERS.alice, lv('priority:HIGH', 'Tinggi', 4))).toEqual(no);
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 4, { kind: 'severity' }))).toEqual(no);
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 4, { deleted_at: '2026-01-01' }))).toEqual(no);
    const r = await db.get("SELECT kind, name, sla_hours, sort_order, deleted_at FROM bug_levels WHERE id = 'priority:HIGH'");
    expect([r.kind, r.name, r.sla_hours, r.sort_order, r.deleted_at]).toEqual(['priority', 'High', 10, 7, null]);
    expect(await one(USERS.admin, lv('priority:HIGH', 'Tinggi', 5))).toEqual([]);
    expect(await one(USERS.admin, lv('priority:HIGH', 'Tinggi', 6, { deleted_at: '2026-01-01' }))).toEqual([]);
    expect(await one(USERS.alice, lv('priority:HIGH', 'High', 7))).toEqual([]); // a deleted level can be added again
  });

  test('review off in a workspace: a decision is refused there', async () => {
    const run: Row = { id: 'r1', testcase_id: 't1', kind: 'run', at: '2026-01-01T00:00:00.000Z', email: USERS.alice.email, status: 'Passed', evidence: 'http://x' };
    const decide = (id: string): Row => ({ id, testcase_id: 't1', kind: 'review', at: '2026-01-02T00:00:00.000Z', email: USERS.alice.email, decision: 'approved', evidence: 'http://x' });
    await db.run("UPDATE workspaces SET approval = 0 WHERE id = 'ws-a'");
    expect((await send(USERS.alice, { tbl: 'tc_events', row: run }, { tbl: 'tc_events', row: decide('d1') })).rejected.map((x) => x.id)).toEqual(['d1']);
    await db.run("UPDATE workspaces SET approval = 1 WHERE id = 'ws-a'");
    expect((await send(USERS.alice, { tbl: 'tc_events', row: decide('d2') })).rejected).toEqual([]);
  });

  test('moving a file renumbers only the codes already taken in the new workspace', async () => {
    await send(USERS.admin, { tbl: 'files', row: { id: 'fb', name: 'fb', workspace_id: 'ws-b', hlc: h(1) } }, { tbl: 'bugs', row: bug('x1', { file_id: 'fb' }) });
    const code = async (id: string) => String((await db.get('SELECT code FROM bugs WHERE id = ?', id)).code);
    expect([await code('b1'), await code('x1')]).toEqual(['BUG-0001', 'BUG-0001']);
    await send(USERS.admin, { tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-b', hlc: h(9) } });
    const all = (await db.all('SELECT code FROM bugs')).map((r) => String(r.code));
    expect(new Set(all).size).toBe(3);
    expect(await code('x1')).toBe('BUG-0001');
    expect(await code('b2')).toBe('BUG-0002'); // was free there, so it stays
  });

  test('a device that sees a renumbered file only through a share gets the new numbers', async () => {
    await send(USERS.admin, { tbl: 'files', row: { id: 'fb', name: 'fb', workspace_id: 'ws-b', hlc: h(1) } }, { tbl: 'bugs', row: bug('x1', { file_id: 'fb' }) },
      { tbl: 'file_shares', row: { id: 'fa:ws-v', file_id: 'fa', workspace_id: 'ws-v', hlc: h(1) } });
    const me = USERS.vendor, dev = await mem('local');
    const sync = () => pullAll(dev, { push: (r) => push(db, me, r), pull: (s, a, v) => pull(db, me, s, a, v) });
    const code = async () => String((await dev.get("SELECT code FROM bugs WHERE id = 'b1'")).code);
    await sync();
    expect(await code()).toBe('BUG-0001');
    await send(USERS.admin, { tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-b', hlc: h(9) } });
    await sync();
    expect(await code()).toBe('BUG-0003'); // 1 is taken in ws-b, 2 is b2's
  });

  test('roles: add, rename, refuse duplicates and used ones, delete', async () => {
    const add = await A.saveRole(db, { code: 'qa_lead', label: 'QA Lead' });
    expect(add).toMatchObject({ ok: true, value: 'qa_lead' });
    expect((await A.saveRole(db, { code: 'qa_lead', label: 'Again' })).ok).toBe(false);
    expect((await A.saveRole(db, { code: 'admin', label: 'X' })).ok).toBe(false);
    expect((await A.saveRole(db, { value: 'qa_lead', label: 'Lead' })).ok).toBe(true);
    expect((await A.listRoles(db)).find((r) => r.value === 'qa_lead')?.label).toBe('Lead');
    expect((await A.deleteRole(db, 'qa_internal')).ok).toBe(false); // alice has it
    expect((await A.deleteRole(db, 'qa_lead')).ok).toBe(true);
    expect((await A.listRoles(db)).some((r) => r.value === 'qa_lead')).toBe(false);
  });

  test('the bell position is per user and never goes back; approval off is told to the client', async () => {
    const id = USERS.alice.id;
    const t = Date.parse('2026-02-01T00:00:00Z');
    await markNotifSeen(db, id, t);
    expect(await markNotifSeen(db, id, t - 1000)).toBe('2026-02-01T00:00:00.000Z');
    await A.updateWorkspace(db, 'ws-a', { approval: false });
    const c = await buildConfig(db, USERS.alice);
    expect(c.notifSeen).toBe('2026-02-01T00:00:00.000Z');
    expect(c.workspaces.find((w) => w.id === 'ws-a')?.approval).toBe(false);
    expect((await buildConfig(db, USERS.bob)).notifSeen).toBe('');
  });
});

describe('levels and due dates', () => {
  let db: Db, ctx: Ctx, fid: string;
  beforeEach(async () => {
    db = await mem('local');
    ctx = { db, clock: createClock('d1'), email: 'pm@x.test', role: 'admin' };
    fid = String((await createFile(ctx, 'ws-a', 'F')).id);
  });
  const addBug = (id: string, over: Row = {}) => db.run('INSERT INTO bugs (id, file_id, title, status_code, priority, severity, report_date, extra, hlc, status_hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, fid, id, 'OPEN', over.priority ?? '', over.severity ?? 'High', '2026-01-01T00:00:00.000Z', over.extra ?? '{}', h(1), h(1));

  test('the due date is the report time plus the SLA, in WIB, and only unfinished bugs are late', () => {
    const p = levelList('priority', null), hours = p[0].slaHours;
    const due = suggestDue(p, p[0].name, '2026-01-01T00:00:00.000Z');
    expect(dueAt({ dueDate: due, priority: p[0].name })).toBe(new Date(Date.parse('2026-01-01T00:00:00Z') + hours * 36e5).toISOString());
    const now = Date.parse('2027-01-01T00:00:00Z');
    expect([isOverdue({ dueDate: due, priority: 'High', status: 'OPEN' }, now), isOverdue({ dueDate: due, priority: 'High', status: 'CLOSED' }, now), isOverdue({ dueDate: '', priority: 'High', status: 'OPEN' }, now)]).toEqual([true, false, false]);
  });
  test('renaming a level renames it on its bugs; a used or last level cannot be deleted', async () => {
    await addBug('b1', { priority: 'High' });
    const high = DEFAULT_LEVELS.priority.find((l) => l.name === 'High')!;
    expect(await saveLevel(ctx, 'priority', { name: 'Tinggi', order: 2, days: 2, hours: 3 }, high.code)).toBe(1);
    expect((await db.get("SELECT priority FROM bugs WHERE id = 'b1'")).priority).toBe('Tinggi');
    expect(levelList('priority', await db.all("SELECT * FROM bug_levels WHERE kind = 'priority'")).find((l) => l.name === 'Tinggi')?.slaHours).toBe(51);
    await expect(deleteLevel(ctx, 'priority', high.code)).rejects.toThrow('masih dipakai 1 bug');
    await expect(saveLevel(ctx, 'priority', { name: 'low', order: 9, days: 1, hours: 0 })).rejects.toThrow('sudah dipakai');
    await expect(saveLevel(ctx, 'priority', { name: 'Zero', order: 9, days: 0, hours: 0 })).rejects.toThrow('minimal 1 jam');
  });
  test('without the admin role a level can be added and its SLA changed, not renamed or deleted', async () => {
    const pm = { ...ctx, role: 'pm_ba' };
    const levels = async () => levelList('priority', await db.all("SELECT * FROM bug_levels WHERE kind = 'priority'"));
    await saveLevel(pm, 'priority', { name: 'Nanti', order: 5, days: 30, hours: 0 });
    await saveLevel(pm, 'priority', { name: 'High', order: 2, days: 1, hours: 0 }, 'HIGH');
    await expect(saveLevel(pm, 'priority', { name: 'Tinggi', order: 2, days: 1, hours: 0 }, 'HIGH')).rejects.toThrow('Hanya admin');
    await expect(deleteLevel(pm, 'priority', 'HIGH')).rejects.toThrow('Hanya admin');
    expect((await levels()).map((l) => [l.name, l.slaHours])).toEqual([['Urgent', 24], ['High', 24], ['Medium', 168], ['Low', 336], ['Nanti', 720]]);
    await deleteLevel(ctx, 'priority', 'HIGH');
    expect((await levels()).some((l) => l.name === 'High')).toBe(false);
  });
  test('a bulk priority change fills an empty due date and keeps one that was set', async () => {
    await addBug('b1'); await addBug('b2', { extra: '{"dueDate":"2026-09-09T09:00"}' });
    expect(await bulkPriority(ctx, ['b1', 'b2'], 'High', DEFAULT_LEVELS.priority)).toBe(2);
    const x = async (id: string) => readExtra((await db.get('SELECT extra FROM bugs WHERE id = ?', id)) as Row);
    expect((await x('b1')).dueDate).toBe(suggestDue(DEFAULT_LEVELS.priority, 'High', '2026-01-01T00:00:00.000Z'));
    expect((await x('b2')).dueDate).toBe('2026-09-09T09:00');
  });
  test('restore skips history that exists already or belongs to someone else', async () => {
    const ev = (id: string, email: string) => db.run("INSERT INTO activity_log (id, ts, actor_email, actor_role, action, label) VALUES (?, '2026-01-01', ?, 'admin', 'login', 'x')", id, email);
    await ev('mine', 'pm@x.test'); await ev('theirs', 'other@x.test');
    const b = parseBackup(JSON.stringify(await makeBackup(db)));
    const own = b.tables.activity_log.length;
    expect(await restoreBackup(ctx, b)).toEqual({ written: 1, skipped: own }); // the file only
    const fresh = await mem('local');
    const r = await restoreBackup({ ...ctx, db: fresh }, b);
    expect(r).toEqual({ written: own, skipped: 1 }); // the file and my own lines; theirs stays out
  });
});

describe('Report QA', () => {
  const at = '2026-03-05T03:00:00.000Z';
  const log = (label: string, actor_email = 'qa@x.test', ts = at) => ({ ts, actor_email, label });
  const tcs = [{ id: 't1', workspaceId: 'ws-a', code: 'LOG-0001', title: 'Happy', module: 'Login', fileId: 'f1', status: 'Passed' }];
  const bugs = [{ id: 'b1', workspaceId: 'ws-a', code: 'BUG-0001', title: 'Crash', module: 'Pay', fileId: 'f2' }];
  const all = { fileId: '', user: '', dateFrom: '2026-03-05', dateTo: '2026-03-05' };
  test('labels written by both the legacy and the new app are read; automatic passes are not QA work', () => {
    expect(parseLabel('Test Case LOG-0001 status diubah dari Open ke Failed (Run)')).toMatchObject({ kind: 'run', status: 'Failed' });
    expect(parseLabel('Bug BUG-0001 diperbarui (status OPEN → RETEST: cek)')).toMatchObject({ kind: 'bugStatus' });
    expect(parseLabel('Test Case LOG-0001 status diubah dari Failed ke Passed (otomatis, bug BUG-0001 Closed)')).toBeNull();
    expect(parseLabel('Login')).toBeNull();
  });
  test('a case run three times counts once with its last result; the day is WIB; totals agree with the table', () => {
    const r = buildQa([
      log('Test Case LOG-0001 status diubah dari Open ke Failed (Run)'), log('Test Case LOG-0001 status diubah dari Failed ke Passed (Run)', 'qa@x.test', '2026-03-05T04:00:00.000Z'),
      log('Bug "Crash" dibuat'), log('Import dari 2 sheet: 5 baru, 3 diperbarui, 0 sama', 'b@x.test'), log('Bug "Late" dibuat', 'qa@x.test', '2026-03-05T17:30:00.000Z'), // 00:30 WIB on the 6th
    ], tcs, bugs, all);
    expect(r.total).toMatchObject({ run: 1, passed: 1, failed: 0, bug: 1, create: 5, edit: 3 });
    expect(work(r.total)).toBe(10);
    expect(tableData('Module', r.modules).foot.at(-1)).toBe(10);
    expect(plainText(r, 'Semua QA', 'x', true)).toContain('Per QA:');
    expect(buildQa([log('Bug "Crash" dibuat')], tcs, bugs, { ...all, fileId: 'f1' }).total.bug).toBe(0); // other file
    expect(summaryLines(buildQa([], tcs, bugs, all))).toEqual(['Tidak ada aktivitas QA tercatat pada rentang ini.']);
  });
  test('the same code in two workspaces is two test cases and two bugs, each under its own module and file', () => {
    const tcs2 = [...tcs, { ...tcs[0], id: 't2', workspaceId: 'ws-b', module: 'Checkout', fileId: 'f3' }];
    const bugs2 = [...bugs, { ...bugs[0], id: 'b2', workspaceId: 'ws-b', module: 'Refund', fileId: 'f3' }];
    const lines = ['ws-a', 'ws-b'].flatMap((workspace_id) => ['Test Case LOG-0001 status diubah dari Open ke Passed (Run)', 'Bug BUG-0001 diperbarui (status OPEN → RETEST: cek)', 'Bug "Crash" dibuat'].map((l) => ({ ...log(l), workspace_id })));
    const r = buildQa(lines, tcs2, bugs2, all);
    expect(r.total).toMatchObject({ run: 2, passed: 2, bugStatus: 2, bug: 2 });
    expect(Object.fromEntries(r.modules.map(([m, n]) => [m, [n.run, n.bugStatus, n.bug]]))).toEqual({ Login: [1, 0, 0], Checkout: [1, 0, 0], Pay: [0, 1, 1], Refund: [0, 1, 1] });
    expect(buildQa(lines, tcs2, bugs2, { ...all, fileId: 'f1' }).total).toMatchObject({ run: 1, bugStatus: 0, bug: 0 });
    // a file shared into ws-c: the line is logged under the user's own workspace
    expect(buildQa([{ ...log('Test Case LOG-0001 diubah'), workspace_id: 'ws-c' }], tcs, bugs, { ...all, fileId: 'f1' }).modules.map(([m]) => m)).toEqual(['Login']);
  });
  test('a run logged under the internal id, before the first sync, and one logged under the number are one test case', () => {
    const ws = { workspace_id: 'ws-a' };
    const lines = [{ ...log('Test Case t1 status diubah dari Open ke Failed (Run)'), ...ws }, { ...log('Test Case LOG-0001 status diubah dari Failed ke Passed (Run)', 'qa@x.test', '2026-03-05T04:00:00.000Z'), ...ws }];
    for (const fileId of ['', 'f1']) {
      const r = buildQa(lines, tcs, bugs, { ...all, fileId });
      expect(r.total).toMatchObject({ run: 1, passed: 1, failed: 0 });
      expect(r.modules.map(([m]) => m)).toEqual(['Login']);
    }
    expect(buildQa(lines.slice(0, 1), tcs, bugs, { ...all, fileId: 'f1' }).total.run).toBe(1);
  });
});

test('QA report: retest queue oldest first, 14-day trend, modules never or long ago run', () => {
  const now = Date.parse('2026-03-20T05:00:00Z');
  const q = ReportCalc.qaStats([
    { id: 1, module: 'A', status: 'Passed', executionDate: '2026-03-20' }, { id: 2, module: 'A', status: 'Open' }, { id: 3, module: 'B', status: 'Failed', executionDate: '2026-02-01' },
  ], [
    { id: 'b1', status: 'RETEST', reportDate: '2026-03-01T00:00:00Z', activity: [{ to: 'RETEST', at: '2026-03-19T05:00:00Z' }] },
    { id: 'b2', status: 'RETEST', reportDate: '2026-03-19T00:00:00Z', activity: [{ to: 'RETEST', at: '2026-03-10T05:00:00Z' }] }, { id: 'b3', status: 'OPEN', reportDate: '2026-03-20T01:00:00Z' },
  ], now);
  expect(q.retest.map((x) => x.bug.id)).toEqual(['b2', 'b1']);
  expect([q.retestLate, q.trend.length, q.runWeek, q.bugsWeek, q.notRun, q.staleRun]).toEqual([1, 14, 1, 2, 1, 1]);
});

test('approval counts: pending is Passed without a decision; a rerun after approval waits again', () => {
  const tc = (id: string): Row => ({ id, file_id: 'f', module: 'M', status: 'Passed' });
  const e = (id: string, t: string, kind: string, at: string, over: Row = {}): Row => ({ id, testcase_id: t, kind, at, email: 'a@x', status: kind === 'run' ? 'Passed' : null, evidence: 'http://x', ...over });
  const d = toDomain([], [tc('t1'), tc('t2'), tc('t3')], [], [], DEFAULT_LEVELS, [
    e('1', 't1', 'run', '2026-01-01T00:00:00Z'), e('2', 't1', 'review', '2026-01-02T00:00:00Z', { decision: 'approved' }),
    e('3', 't2', 'run', '2026-01-01T00:00:00Z'), e('4', 't2', 'review', '2026-01-02T00:00:00Z', { decision: 'approved' }), e('5', 't2', 'run', '2026-01-03T00:00:00Z', { evidence: 'http://y' }),
  ]);
  expect(approvalCounts(d.tcs)).toEqual({ approved: 1, rejected: 0, pending: 2, ready: 3 });
  expect(approvalCounts(d.tcs, '2026-02-01').approved).toBe(0);
});

describe('bug import', () => {
  let db: Db, ctx: Ctx, fid: string, base: BugImportCtx;
  const sheet = (rows: unknown[][], name = 'Login') => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name); return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })); };
  beforeEach(async () => {
    db = await mem('local');
    ctx = { db, clock: createClock('d1'), email: 'qa@x.test', role: 'qa_internal', memberOf: ['ws-a'] };
    fid = String((await createFile(ctx, 'ws-a', 'F')).id);
    const tc: Row = { id: 't1', code: 'LOG-0001', file_id: fid, module: 'Login', scenario: 'Happy path', steps: '<ol><li>open the page</li><li>press login</li></ol>', expected_result: 'user gets in', actual_result: 'error 500', status: 'Failed', evidence: 'http://e/1', ws: 'ws-a' };
    base = { fileId: fid, workspaceId: 'ws-a', email: 'qa@x.test', role: 'qa_internal', perms: null as never, tcs: [tc], bugs: [], statuses: DEFAULT_STATUS_MASTER, levels: DEFAULT_LEVELS, users: ['dev@x.test'] };
  });
  test('the template lists Failed and Blocked cases that have no bug; filled in and imported it makes linked bugs', async () => {
    const t = bugTemplate(base.tcs, [], DEFAULT_LEVELS, false);
    expect(t.fromTestcases).toBe(1);
    expect(bugTemplate(base.tcs, [{ test_case_id: 't1' }], DEFAULT_LEVELS, false).fromTestcases).toBe(0);
    const plan = planBugImport(parseBugSheets(sheet([['Test Case ID', 'Module', 'Bug Title *', 'Severity', 'Status'], ['LOG-0001', 'Login', 'Login page returns 500', 'High', 'Closed']])), base);
    expect([plan.add.length, plan.failed]).toEqual([1, 0]);
    await importBugs(ctx, 'ws-a', plan);
    const b = (await db.get('SELECT * FROM bugs')) as Row;
    expect([b.test_case_id, b.status_code, b.severity, b.tester]).toEqual(['t1', 'OPEN', 'High', 'qa@x.test']); // not an admin: starts at the first status
    // the same file again adds nothing
    const again = planBugImport(parseBugSheets(sheet([['Test Case ID', 'Module', 'Bug Title'], ['LOG-0001', 'Login', ' login  page returns 500']])), { ...base, bugs: [b] });
    expect([again.add.length, again.same]).toEqual([0, 1]);
  });
  test('an imported priority sets the due date from the stored report date; no priority, no due date', async () => {
    const rows = parseBugSheets(sheet([['Bug Title', 'Actual Result', 'Priority'], ['urgent one', 'x', 'Urgent'], ['plain one', 'x', '']]));
    try {
      setSystemTime(new Date('2026-03-05T18:00:00.000Z'));
      const plan = planBugImport(rows, { ...base, role: 'admin' });
      setSystemTime(new Date('2026-03-05T18:10:00.000Z'));
      await importBugs({ ...ctx, role: 'admin' }, 'ws-a', plan);
    } finally { setSystemTime(); }
    const get = async (title: string) => (await db.get('SELECT * FROM bugs WHERE title = ?', title)) as Row;
    const urgent = await get('urgent one');
    expect([urgent.priority, urgent.report_date]).toEqual(['Urgent', '2026-03-05T18:00:00.000Z']);
    expect(readExtra(urgent)).toMatchObject({ dueDate: '2026-03-07T01:00', dueDateBy: 'qa@x.test' }); // 24 hours later, in WIB
    expect(readExtra(await get('plain one')).dueDate ?? '').toBe('');
    // a role that may not set priority imports neither
    const [row] = planBugImport(rows, base).add;
    expect([row.priority, readExtra(row).dueDate ?? '']).toEqual(['', '']);
  });
  test('a hyperlinked cell keeps its address, not only its caption', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Evidence'], ['Bukti 1']]);
    ws.A2.l = { Target: 'https://drive.test/x' };
    linkCells(ws);
    expect(ws.A2.v).toBe('Bukti 1\nhttps://drive.test/x');
  });
  test('export names carry workspace, file, kind and the WIB day', () => {
    expect(exportFileName('Toko/POS', '', 'BugReport', 'xlsx', Date.parse('2026-03-05T18:00:00Z'))).toBe('Toko-POS_Semua File_BugReport_2026-03-06.xlsx');
  });
});

test('admin answers are never cached', () => {
  expect([adminJson([]).headers.get('Cache-Control'), adminJson({ error: 'x' }, 409).headers.get('Cache-Control'), adminJson({}, 409).status]).toEqual(['no-store', 'no-store', 409]);
});
