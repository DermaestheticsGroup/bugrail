// Legacy MongoDB -> local files, over SSH. Read-only on the server: nothing is written or installed there.
// bun --env-file=<file with SSH_COMMAND, SSH_PASSWORD> scripts/extract-mongo.ts [--out ../data/mongo] [--check] [--restore mongodb://127.0.0.1:27018/bugrail_legacy]
//
// The remote half runs inside the legacy app's own directory and opens the database through its db.js, so the
// MongoDB credential stays on the server. Output: <out>/<collection>.ndjson (canonical EJSON, mongoimport-ready),
// kv.json (what migrate-kv-to-turso.ts --from-json reads) and manifest.json (counts and hashes).
// The dump holds user records with passwords: files are 0600 and data/ is gitignored.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { parseSshCommand, parseDump, kvBlobs } from '../lib/migrate/dump';
import { writePrivateFileAtomic as writePrivateFile } from '../lib/migrate/private-file';

const { values: a } = parseArgs({ options: {
  out: { type: 'string', default: '../data/mongo' }, check: { type: 'boolean' }, restore: { type: 'string' },
  'remote-dir': { type: 'string', default: '/opt/qa-monitor/server' },
} });
const { SSH_COMMAND, SSH_PASSWORD } = process.env;
if (!SSH_COMMAND || !SSH_PASSWORD) { console.error('set SSH_COMMAND and SSH_PASSWORD (use bun --env-file=...)'); process.exit(2); }
if (!/^[\w./-]+$/.test(a['remote-dir'])) { console.error('--remote-dir: plain path only'); process.exit(2); }

// console.log goes to stderr so dotenv's banner cannot corrupt the stream.
const REMOTE_DUMP = `
console.log = console.error;
const { getDb } = require('./db');
const { BSON } = require('mongodb');
const gz = require('zlib').createGzip();
gz.pipe(process.stdout);
const put = (o) => new Promise((ok) => gz.write(JSON.stringify(o) + '\\n', ok));
(async () => {
  const db = await getDb();
  const cols = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith("system.") && n !== "sessions"); // sessions = live login tokens, never copied
  for (const c of cols) {
    let n = 0;
    for await (const d of db.collection(c).find()) { await put({ c, d: BSON.EJSON.serialize(d, { relaxed: false }) }); n++; }
    await put({ c, end: n });
  }
  await put({ done: cols.length });
  gz.end(); gz.on('end', () => {}); process.stdout.on('finish', () => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
})().catch((e) => { console.error('remote: ' + e.name + ' ' + (e.code || '')); process.exit(1); });
`;
const REMOTE_CHECK = `
console.log = console.error;
const { getDb } = require('./db');
(async () => {
  const db = await getDb(); const out = {};
  for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) out[c.name] = await db.collection(c.name).countDocuments();
  process.stdout.write(JSON.stringify(out) + '\\n', () => process.exit(0));
})().catch((e) => { console.error('remote: ' + e.name + ' ' + (e.code || '')); process.exit(1); });
`;

// The password reaches ssh through SSH_ASKPASS and the environment: never argv, never a file.
function ssh(script: string): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'bugrail-askpass-'));
  const ask = join(dir, 'askpass');
  writeFileSync(ask, '#!/bin/sh\nprintf "%s\\n" "$BUGRAIL_SSH_PASSWORD"\n', { mode: 0o700 });
  const { bin, args } = parseSshCommand(SSH_COMMAND as string);
  return new Promise<Buffer>((ok, fail) => {
    const p = spawn(bin, ['-T', '-o', 'NumberOfPasswordPrompts=1', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', ...args, `cd ${a['remote-dir']} && exec node -`], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0', BUGRAIL_SSH_PASSWORD: SSH_PASSWORD } as unknown as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const chunks: Buffer[] = [];
    p.stdout.on('data', (b: Buffer) => chunks.push(b));
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`ssh exited with ${code}`))));
    p.stdin.end(script);
  }).finally(() => rmSync(dir, { recursive: true, force: true }));
}

if (a.check) { console.log((await ssh(REMOTE_CHECK)).toString().trim()); process.exit(0); }

const collections = parseDump(gunzipSync(await ssh(REMOTE_DUMP)).toString('utf8')); // throws on a truncated stream
const out = resolve(a.out);
const tmp = `${out}.partial`;
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true, mode: 0o700 });
const manifest: Record<string, { docs: number; bytes: number; sha256: string }> = {};
for (const [name, docs] of collections) {
  const text = docs.map((d) => JSON.stringify(d) + '\n').join('');
  writePrivateFile(join(tmp, `${name}.ndjson`), text);
  manifest[name] = { docs: docs.length, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
}
writePrivateFile(join(tmp, 'kv.json'), JSON.stringify(kvBlobs(collections.get('kv_store') ?? [])));
writePrivateFile(join(tmp, 'manifest.json'), JSON.stringify({ extractedAt: new Date().toISOString(), collections: manifest }, null, 2));
// Keep the previous dump: a new extraction never destroys the only copy.
try { renameSync(out, `${out}.${new Date().toISOString().replace(/[:.]/g, '-')}`); } catch { /* first run */ }
renameSync(tmp, out);
chmodSync(out, 0o700);
console.log(JSON.stringify(manifest, null, 2));

if (a.restore) {
  const u = new URL(a.restore);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) { console.error('--restore only writes to a local MongoDB'); process.exit(2); }
  for (const name of collections.keys()) {
    const r = spawnSync('mongoimport', ['--uri', a.restore, '--collection', name, '--drop', '--file', join(out, `${name}.ndjson`)], { stdio: 'inherit' });
    if (r.status !== 0) { console.error(`mongoimport failed for ${name}`); process.exit(1); }
  }
}
