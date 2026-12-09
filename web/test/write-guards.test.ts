import { beforeEach, describe, expect, test } from 'bun:test';
import { connect } from '@tursodatabase/database';
import { applyMigrations } from '../db/migrate';
import { push } from '../lib/sync/server';
import { USERS, seedUsers } from '../lib/sync/users';
import { can } from '../lib/domain/auth';
import type { Db, Row } from '../lib/db-types';

let db: Db;
const h = (ms: number) => `${String(ms).padStart(15, '0')}-00000-a`;
const tc = (over: Row = {}): Row => ({ id: 't1', file_id: 'fa', module: 'M', status: 'Open', evidence: '', hlc: h(2), status_hlc: h(2), ...over });

beforeEach(async () => {
  process.env.BUGRAIL_DEV_AUTH = '1';
  db = (await connect(':memory:')) as unknown as Db;
  await applyMigrations(db, 'server');
  await seedUsers(db);
  await push(db, USERS.admin, [{ tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-a', hlc: h(1) } }]);
});

describe('server write guards', () => {
  test('a non-Open test case status needs evidence', async () => {
    const r = await push(db, USERS.alice, [{ tbl: 'testcases', row: tc({ status: 'Passed' }) }]);
    expect(r.rejected[0].reason).toBe('a non-Open status needs evidence');
    const ok = await push(db, USERS.alice, [{ tbl: 'testcases', row: tc({ status: 'Passed', evidence: 'https://x' }) }]);
    expect(ok.accepted).toEqual(['t1']);
  });
  test('admins are held to the same evidence rule', async () => {
    const r = await push(db, USERS.admin, [{ tbl: 'testcases', row: tc({ status: 'Failed' }) }]);
    expect(r.rejected[0].reason).toBe('a non-Open status needs evidence');
  });
  test('the vendor seed role can neither review nor verify bug fixes', () => {
    expect(can({ role: 'qa_vendor' }, 'testcase_approve')).toBe(false);
    expect(can({ role: 'qa_vendor' }, 'bugreport_statusQA')).toBe(false);
    expect(can({ role: 'qa_internal' }, 'testcase_approve')).toBe(true);
  });
});
