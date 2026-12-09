import { beforeEach, describe, expect, test } from 'bun:test';
import { connect } from '@tursodatabase/database';
import { applyMigrations } from '../db/migrate';
import { push } from '../lib/sync/server';
import { USERS, seedUsers } from '../lib/sync/users';
import { deriveReview, reviewError, type TcEvent } from '../lib/domain/review';
import { legacyTcEvents } from '../lib/migrate/kv';
import type { Db, Row } from '../lib/db-types';

const ev = (id: string, at: string, over: Partial<TcEvent>): TcEvent => ({ id, testcase_id: 't1', kind: 'run', at, email: 'v@x', ...over });

describe('deriveReview', () => {
  test('no events: not run, vendor court', () => {
    expect(deriveReview([])).toMatchObject({ state: 'not_run', court: 'vendor' });
  });
  test('a run waits for internal review', () => {
    expect(deriveReview([ev('1', '2026-12-01T01:00:00Z', { status: 'Passed', evidence: 'link' })])).toMatchObject({ state: 'awaiting_review', court: 'internal', since: '2026-12-01T01:00:00Z' });
  });
  test('returned puts the ball with the vendor; a new run is a resubmission', () => {
    const run1 = ev('1', '2026-12-01T01:00:00Z', { status: 'Passed' });
    const ret = ev('2', '2026-12-02T01:00:00Z', { kind: 'review', decision: 'returned', reason: 'evidence_missing' });
    expect(deriveReview([run1, ret])).toMatchObject({ state: 'returned', court: 'vendor' });
    const run2 = ev('3', '2026-12-03T01:00:00Z', { status: 'Passed', evidence: 'new' });
    expect(deriveReview([run2, ret, run1])).toMatchObject({ state: 'resubmitted', court: 'internal' });
  });
  test('an approval followed by a new run no longer counts as current', () => {
    const a = ev('2', '2026-12-02T00:00:00Z', { kind: 'review', decision: 'approved' });
    expect(deriveReview([ev('1', '2026-12-01T00:00:00Z', { status: 'Passed' }), a]).state).toBe('approved');
    expect(deriveReview([ev('1', '2026-12-01T00:00:00Z', { status: 'Passed' }), a, ev('3', '2026-12-04T00:00:00Z', { status: 'Failed' })]).state).toBe('resubmitted');
  });
  test('resetting to Open after a review sends the case back to the vendor, not to review', () => {
    const a = ev('2', '2026-12-02T00:00:00Z', { kind: 'review', decision: 'approved' });
    const reset = ev('3', '2026-12-03T00:00:00Z', { status: 'Open' });
    expect(deriveReview([ev('1', '2026-12-01T00:00:00Z', { status: 'Passed' }), a, reset])).toMatchObject({ state: 'not_run', court: 'vendor' });
  });
  test('server_at wins over the device clock', () => {
    const run = ev('1', '2030-01-01T00:00:00Z', { status: 'Passed', server_at: '2026-12-01T00:00:00Z' });
    const rev = ev('2', '2026-12-02T00:00:00Z', { kind: 'review', decision: 'approved' });
    expect(deriveReview([run, rev]).state).toBe('approved');
  });
});

describe('reviewError', () => {
  test('return needs a known reason, works without a run', () => {
    expect(reviewError({ decision: 'returned', reason: 'evidence_missing' }, false)).toBeNull();
    expect(reviewError({ decision: 'returned', reason: 'nope' }, false)).toBe('a reason code is required');
  });
  test('approve needs a run; reject needs a note', () => {
    expect(reviewError({ decision: 'approved' }, false)).toMatch(/no run/);
    expect(reviewError({ decision: 'rejected', reason: 'result_wrong', note: '' }, true)).toMatch(/note/);
  });
});

describe('legacyTcEvents', () => {
  test('old approval becomes one run and one review', () => {
    const out = legacyTcEvents({ id: 'T', status: 'Passed', lastRunAt: '2026-11-20T02:00:00Z', executedBy: 'v@x', evidence: 'e', approval: { result: 'rejected', by: 'q@x', at: '2026-11-21T02:00:00Z', note: 'kurang' } });
    expect(out.map((r) => [r.kind, r.decision ?? r.status])).toEqual([['run', 'Passed'], ['review', 'rejected']]);
    expect(out[1].reason).toBe('result_wrong');
  });
  test('an Open case with no approval has no events', () => {
    expect(legacyTcEvents({ id: 'T', status: 'Open' })).toEqual([]);
  });
});

describe('sync: tc_events', () => {
  let db: Db;
  const h = (ms: number) => `${String(ms).padStart(15, '0')}-00000-a`;
  const run = (id: string, email: string, over: Row = {}): Row => ({ id, testcase_id: 't1', kind: 'run', at: '2026-12-01T00:00:00Z', email, status: 'Passed', evidence: 'x', ...over });
  beforeEach(async () => {
    process.env.BUGRAIL_DEV_AUTH = '1';
    db = (await connect(':memory:')) as unknown as Db;
    await applyMigrations(db, 'server');
    await seedUsers(db);
    await push(db, USERS.admin, [
      { tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-a', hlc: h(1) } },
      { tbl: 'testcases', row: { id: 't1', file_id: 'fa', module: 'M', status: 'Open', hlc: h(1), status_hlc: h(1) } },
    ]);
  });

  test('a run is stamped with server time', async () => {
    const r = await push(db, USERS.alice, [{ tbl: 'tc_events', row: run('e1', USERS.alice.email) }]);
    expect(r.accepted).toEqual(['e1']);
    expect((await db.get("SELECT server_at FROM tc_events WHERE id = 'e1'")).server_at).toBeTruthy();
  });
  test('nobody writes an event in someone else\'s name, admin included', async () => {
    const r = await push(db, USERS.admin, [{ tbl: 'tc_events', row: run('e1', USERS.alice.email) }]);
    expect(r.rejected[0].reason).toBe('event author is not you');
  });
  test('review needs testcase_approve and a valid decision', async () => {
    await push(db, USERS.alice, [{ tbl: 'tc_events', row: run('e1', USERS.alice.email) }]);
    const pm = await push(db, USERS.pm, [{ tbl: 'tc_events', row: run('e2', USERS.pm.email, { kind: 'review', decision: 'approved' }) }]);
    expect(pm.rejected[0].reason).toBe('not allowed: testcase_approve');
    const bad = await push(db, USERS.bob, [{ tbl: 'tc_events', row: run('e3', USERS.bob.email, { kind: 'review', decision: 'returned', reason: '' }) }]);
    expect(bad.rejected[0].reason).toBe('a reason code is required');
    const ok = await push(db, USERS.bob, [{ tbl: 'tc_events', row: run('e4', USERS.bob.email, { kind: 'review', decision: 'approved' }) }]);
    expect(ok.accepted).toEqual(['e4']);
  });
  test('a vendor cannot review, and cannot see another workspace\'s test case', async () => {
    const r = await push(db, USERS.vendor, [{ tbl: 'tc_events', row: run('e1', USERS.vendor.email) }]);
    expect(r.rejected[0].reason).toBe('test case not visible');
    await push(db, USERS.admin, [
      { tbl: 'files', row: { id: 'fv', name: 'fv', workspace_id: 'ws-v', hlc: h(2) } },
      { tbl: 'testcases', row: { id: 'tv', file_id: 'fv', module: 'M', status: 'Open', hlc: h(2), status_hlc: h(2) } },
    ]);
    const own = await push(db, USERS.vendor, [{ tbl: 'tc_events', row: run('e2', USERS.vendor.email, { testcase_id: 'tv' }) }]);
    expect(own.accepted).toEqual(['e2']);
    const rv = await push(db, USERS.vendor, [{ tbl: 'tc_events', row: run('e3', USERS.vendor.email, { testcase_id: 'tv', kind: 'review', decision: 'approved' }) }]);
    expect(rv.rejected[0].reason).toBe('not allowed: testcase_approve');
  });
});
