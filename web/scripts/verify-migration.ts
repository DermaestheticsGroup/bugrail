// Proves a migrated server.db against the legacy dump: row counts, then a full export compared field by field.
// bun scripts/verify-migration.ts --from-json ../data/mongo/kv.json --db ../data/bugrail.db
// Read-only. Exits 1 on any difference that is not one of the intentional ones below. Prints paths only, never values.
import { connect } from '@tursodatabase/database';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { blobsFromJson, diffKv, exportKv, type KvBlobs, type Rec } from '../lib/migrate/kv';
import type { Db } from '../lib/db-types';

const { values: a } = parseArgs({ options: { 'from-json': { type: 'string' }, db: { type: 'string' } } });
if (!a['from-json'] || !a.db) { console.error('give --from-json <kv.json> and --db <server.db>'); process.exit(2); }
const src = blobsFromJson(readFileSync(a['from-json'], 'utf8'));
const db = (await connect(a.db)) as unknown as Db;
const settings: Rec = src.qa_settings ?? {};
const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const sum = (rows: Rec[] | undefined, f: (r: Rec) => number) => (rows ?? []).reduce((n, r) => n + f(r), 0);

const want: Record<string, number> = {
  files: len(src.qa_files) + ([...(src.qa_testcases ?? []), ...(src.qa_bugs ?? [])].some((r) => !r.fileId) ? 1 : 0),
  testcases: len(src.qa_testcases), bugs: len(src.qa_bugs), activity_log: len(src.qa_activity_log),
  bug_events: sum(src.qa_bugs, (b) => len(b.activity) + len(b.comments) + len(b.assignments)),
  users: len(settings.users), workspaces: len(settings.workspaces) + ((src.qa_files ?? []).some((f) => !f.workspaceId) ? 1 : 0),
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

const { blobs } = await exportKv(db, { originalSettings: src.qa_settings });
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
const diffs = diffKv(same(src), same(blobs as KvBlobs));
// Intentional: duplicate numbers renumbered, old priority aliases and 'Not Run' normalized, keys the old app filled in at load,
// and email case (sign-in ignores it).
const intended = [/^qa_(testcases|bugs)\[\d+\]\.code$/, /^qa_bugs\[\d+\]\.priority$/, /^qa_testcases\[\d+\]\.status$/, /^qa_settings\.rolePermissions\./, /^qa_settings\.users\[\d+\]\.email$/];
const group = (list: typeof diffs) => {
  const out: Record<string, number> = {};
  for (const d of list) { const k = d.path.replace(/\[\d+\]/g, '[]'); out[k] = (out[k] ?? 0) + 1; }
  return out;
};
const real = diffs.filter((d) => !intended.some((re) => re.test(d.path)));
console.log('intentional differences:', group(diffs.filter((d) => !real.includes(d))));
console.log('other differences:', group(real));
if (bad || real.length) { console.error('FAIL'); process.exit(1); }
console.log('PASS');
