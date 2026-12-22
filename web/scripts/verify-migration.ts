// Proves a migrated server.db against the legacy dump: row counts, then a full export compared field by field.
// bun scripts/verify-migration.ts --from-json ../data/mongo/kv.json --db ../data/bugrail.db
// Read-only. The intentional changes are applied to the source first (lib/migrate/expected.ts), then any difference exits 1.
// Prints paths and counts only, never values. Passwords are stored hashed, so they are not compared.
import { connect } from '@tursodatabase/database';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { NO_PASSWORD, expectedKv } from '../lib/migrate/expected';
import { blobsFromJson, diffKv, exportKv, type KvBlobs, type Rec } from '../lib/migrate/kv';
import type { Db } from '../lib/db-types';

const { values: a } = parseArgs({ options: { 'from-json': { type: 'string' }, db: { type: 'string' } } });
if (!a['from-json'] || !a.db) { console.error('give --from-json <kv.json> and --db <server.db>'); process.exit(2); }
const src = blobsFromJson(readFileSync(a['from-json'], 'utf8'));
const expected = expectedKv(src);
const db = (await connect(a.db)) as unknown as Db;
const settings: Rec = src.qa_settings ?? {};
const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const sum = (rows: Rec[] | undefined, f: (r: Rec) => number) => (rows ?? []).reduce((n, r) => n + f(r), 0);

const want: Record<string, number> = {
  files: len(expected.qa_files),
  testcases: len(src.qa_testcases), bugs: len(src.qa_bugs), activity_log: len(src.qa_activity_log),
  bug_events: sum(src.qa_bugs, (b) => len(b.activity) + len(b.comments) + len(b.assignments)),
  users: len(settings.users), workspaces: len(settings.workspaces) + ((expected.qa_files ?? []).some((f) => !f.workspaceId) ? 1 : 0),
};
let bad = 0;
for (const [t, n] of Object.entries(want)) {
  const got = Number((await db.get(`SELECT count(*) AS n FROM ${t}`)).n);
  if (got !== n) bad++;
  console.log(`${got === n ? 'ok  ' : 'DIFF'} ${t}: ${got} of ${n}`);
}
for (const t of ['testcases', 'bugs']) {
  const dup = await db.all(`SELECT x.code FROM ${t} x JOIN files f ON f.id = x.file_id WHERE x.code != '' GROUP BY f.workspace_id, x.code HAVING count(*) > 1`);
  if (dup.length) bad++;
  console.log(`${dup.length ? 'DIFF' : 'ok  '} ${t}: ${dup.length} duplicate numbers`);
}

const { blobs } = await exportKv(db, { originalSettings: src.qa_settings, tempPassword: () => NO_PASSWORD });
/* Same meaning, different spelling: an empty list or a missing one, master rows in stored or display order, and the old
   single workspaceId that workspaceIds replaced. Both sides are put in one form so a real loss still shows. */
const same = (kv: KvBlobs): KvBlobs => {
  const s: Rec = kv.qa_settings ?? {};
  const orNone = (v: unknown) => (len(v) ? v : undefined);
  return {
    ...kv,
    qa_files: (kv.qa_files ?? []).map((f) => ({ ...f, sharedWith: orNone(f.sharedWith) })),
    qa_settings: {
      ...s, customFieldDefs: orNone(s.customFieldDefs),
      bugStatusMaster: [...(s.bugStatusMaster ?? [])].sort((x: Rec, y: Rec) => x.order - y.order),
      users: (s.users ?? []).map(({ workspaceId, workspaceIds, ...u }: Rec) => ({ ...u, workspaceIds: orNone([...new Set([...(workspaceIds ?? []), ...(workspaceId ? [workspaceId] : [])])].sort()) })),
    },
  };
};
const real = diffKv(same(expected), same(blobs as KvBlobs));
const group = (list: typeof real) => {
  const out: Record<string, number> = {};
  for (const d of list) { const k = d.path.replace(/\[\d+\]/g, '[]'); out[k] = (out[k] ?? 0) + 1; }
  return out;
};
console.log('intentional changes:', group(diffKv(same(src), same(expected))));
console.log('differences from the expected result:', group(real));
if (bad || real.length) { console.error('FAIL'); process.exit(1); }
console.log('PASS');
