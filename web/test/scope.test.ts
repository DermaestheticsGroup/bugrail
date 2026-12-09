import { beforeEach, describe, expect, test } from 'bun:test';
import { connect } from '@tursodatabase/database';
import { applyMigrations } from '../db/migrate';
import { push } from '../lib/sync/server';
import { USERS, seedUsers } from '../lib/sync/users';
import { coverageGaps, parseAreas } from '../lib/domain/scope';
import { ReportCalc } from '../lib/domain/report';
import type { Db } from '../lib/db-types';

describe('coverageGaps', () => {
  const tcs = [
    { module: 'Promotion', scenario: 'Validasi kode promo kosong', expectedResult: 'Muncul pesan error' },
    { module: 'promotion ', scenario: 'Diskon 10%', expected_result: 'Kalkulasi harga benar' },
  ];
  test('a module in scope with no tests is a gap; areas match case-insensitively across the module', () => {
    expect(coverageGaps([
      { module: 'Promotion', areas: parseAreas('validasi, kalkulasi harga, jurnal') },
      { module: 'Campaign', areas: [] },
    ], tcs)).toEqual([
      { module: 'Promotion', noTests: false, missingAreas: ['jurnal'] },
      { module: 'Campaign', noTests: true, missingAreas: [] },
    ]);
  });
});

describe('goLive with expected modules', () => {
  test('a feature with no tests makes the verdict INCOMPLETE instead of being invisible', () => {
    const tcs = [{ module: 'Promotion', status: 'Passed' }];
    expect(ReportCalc.goLive(tcs as never, []).verdict).not.toBe('INCOMPLETE');
    const g = ReportCalc.goLive(tcs as never, [], ['Campaign', 'promotion']);
    expect(g.verdict).toBe('INCOMPLETE');
    expect(g.modules.map((m: { module: string }) => m.module).sort()).toEqual(['Campaign', 'Promotion']);
  });
  test('a module with stray whitespace still matches its scope entry', () => {
    const tcs = [{ module: 'Promotion ', status: 'Passed' }];
    expect(coverageGaps([{ module: 'Promotion', areas: [] }], tcs)).toEqual([]);
    const g = ReportCalc.goLive(tcs as never, [], ['Promotion']);
    expect(g.verdict).toBe('GO');
    expect(g.modules).toHaveLength(1);
  });
});

describe('sync: scope_items', () => {
  let db: Db;
  const h = (ms: number) => `${String(ms).padStart(15, '0')}-00000-a`;
  beforeEach(async () => {
    process.env.BUGRAIL_DEV_AUTH = '1';
    db = (await connect(':memory:')) as unknown as Db;
    await applyMigrations(db, 'server');
    await seedUsers(db);
    await push(db, USERS.admin, [{ tbl: 'files', row: { id: 'fa', name: 'fa', workspace_id: 'ws-a', hlc: h(1) } }]);
  });
  test('PM and internal QA may set scope; the vendor may not', async () => {
    const row = (id: string) => ({ id, file_id: 'fa', module: 'Campaign', areas: '', hlc: h(2) });
    expect((await push(db, USERS.pm, [{ tbl: 'scope_items', row: row('s1') }])).accepted).toEqual(['s1']);
    expect((await push(db, USERS.alice, [{ tbl: 'scope_items', row: row('s2') }])).accepted).toEqual(['s2']);
    await push(db, USERS.admin, [{ tbl: 'file_shares', row: { id: 'fa:ws-v', file_id: 'fa', workspace_id: 'ws-v', hlc: h(3) } }]);
    expect((await push(db, USERS.vendor, [{ tbl: 'scope_items', row: row('s3') }])).rejected[0].reason).toBe('not allowed to set scope');
  });
});
