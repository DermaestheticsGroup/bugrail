// scripts/verify-migration.ts, run as the runbook runs it. Its exit code is the proof that a migration is correct.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connect } from '@tursodatabase/database';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations } from '../db/migrate';
import { transformKv, writeServerDb, type KvBlobs, type Rec } from '../lib/migrate/kv';
import type { Db } from '../lib/db-types';
import { legacyKv } from './fixtures/legacy-kv';

let dir: string, src: KvBlobs, n = 0;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'verify-'));
  src = legacyKv(1);
  for (const u of src.qa_settings!.users as Rec[]) delete u.lastSeen; // a key the migration really drops
  writeFileSync(join(dir, 'kv.json'), JSON.stringify(src));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function verify(change?: (db: Db) => Promise<unknown>, kv?: KvBlobs) {
  const file = join(dir, `${++n}.db`), json = kv ? join(dir, `${n}.json`) : join(dir, 'kv.json');
  if (kv) writeFileSync(json, JSON.stringify(kv));
  const conn = await connect(file);
  const db = conn as unknown as Db;
  await applyMigrations(db, 'server');
  await writeServerDb(db, await transformKv(structuredClone(kv ?? src), { hash: async () => 'x' }));
  await change?.(db);
  await conn.close();
  const p = Bun.spawnSync(['bun', join(import.meta.dir, '../scripts/verify-migration.ts'), '--from-json', json, '--db', file]);
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}

describe('verify-migration', () => {
  test('passes a correct migration, with its intentional changes', async () => {
    const r = await verify();
    expect(r.out).toContain('PASS');
    expect(r.code).toBe(0);
  });
  test('passes saved masters in any order, with a renamed priority', async () => {
    const r = await verify(undefined, {
      qa_files: [{ id: 'F', name: 'f', workspaceId: 'w' }], qa_testcases: [], qa_activity_log: [],
      qa_bugs: [{ id: 'B', code: 'BUG-0001', fileId: 'F', status: 'Open', priority: 'Highest' }],
      qa_settings: {
        users: [], workspaces: [{ id: 'w', name: 'W' }], bugStatusMaster: [{ code: 'OPEN', name: 'Open', order: 1 }],
        bugPriorityMaster: [{ code: 'LOW', name: 'Low', order: 2, slaDays: 14 }, { code: 'URGENT', name: 'Mendesak', order: 1, slaHours: 24 }],
      },
    });
    expect(r.out).toContain('PASS');
    expect(r.code).toBe(0);
  });

  const wrong: [string, string, string][] = [
    ['a test case status', "UPDATE testcases SET status = 'Zz-secret' WHERE id = 'TC-1'", 'qa_testcases[].status'],
    ['a normalized status left as it was', "UPDATE testcases SET status = 'Not Run' WHERE id = (SELECT id FROM testcases WHERE status = 'Open' AND code LIKE 'LOG-%' LIMIT 1)", 'qa_testcases[].status'],
    ['a bug priority', "UPDATE bugs SET priority = CASE priority WHEN 'High' THEN 'Low' ELSE 'High' END WHERE id = 'BUG-1'", 'qa_bugs[].priority'],
    ['a bug status', "UPDATE bugs SET status_code = CASE status_code WHEN 'OPEN' THEN 'CLOSED' ELSE 'OPEN' END WHERE id = 'BUG-1'", 'qa_bugs[].status'],
    ['a bug code', "UPDATE bugs SET code = 'BUG-9999' WHERE id = 'BUG-1'", 'qa_bugs[].code'],
    ['a renumbered test case code', "UPDATE testcases SET code = 'LOG-9999' WHERE id = 'TC-DUP2'", 'qa_testcases[].code'],
    ['a permission', `UPDATE secrets SET value = replace(value, '"bugreport_create":true', '"bugreport_create":false') WHERE key = 'role_permissions'`, 'rolePermissions.qa_vendor.bugreport_create'],
    ['a user email', "UPDATE users SET email = 'zz-secret@x.test' WHERE email = 'ann@x.test'", 'qa_settings.users[].email'],
  ];
  test.each(wrong)('fails on a wrong value: %s', async (_name, sql, path) => {
    const r = await verify((db) => db.run(sql));
    expect(r.code).toBe(1);
    expect(r.out.slice(r.out.indexOf('differences from'))).toContain(path);
    expect(r.out).not.toMatch(/zz-secret|ann@x\.test|9999/i); // paths and counts only
  });
});
