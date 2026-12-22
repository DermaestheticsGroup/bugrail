// VM release, run from a developer machine. Guide: docs/runbook-cutover.md
// bun --env-file=<file with SSH_COMMAND, SSH_PASSWORD> scripts/release-vm.ts <step> --site <file name in nginx sites-available> --host <public host name>
//   check                      read-only: is the server as expected?
//   prepare --package <tgz> --node <node tar.xz>    uploads next to the old app; users notice nothing
//   cutover --yes [--dump <dir>] freeze, copy the data, switch. Any failure puts the old app back
//   rollback --yes             old unit and nginx file back; MongoDB is as it was at the freeze
// The password goes to ssh through SSH_ASKPASS and to sudo through stdin: never argv, never a file, never printed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseSshCommand } from '../lib/migrate/dump';

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: {
  site: { type: 'string' }, host: { type: 'string' }, package: { type: 'string' }, node: { type: 'string' }, dump: { type: 'string' }, yes: { type: 'boolean' }, insecure: { type: 'boolean' },
} });
const step = positionals[0];
const { SSH_COMMAND, SSH_PASSWORD } = process.env;
if (!SSH_COMMAND || SSH_PASSWORD === undefined) { console.error('set SSH_COMMAND and SSH_PASSWORD (use bun --env-file=...)'); process.exit(2); }
if (!a.site || !a.host || ![a.site, a.host].every((x) => /^[\w.-]+$/.test(x))) { console.error('--site and --host are required, plain names only'); process.exit(2); }
if ((step === 'cutover' || step === 'rollback') && !a.yes) { console.error(`${step} changes production: add --yes`); process.exit(2); }

const dir = mkdtempSync(join(tmpdir(), 'bugrail-release-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const ask = join(dir, 'askpass');
writeFileSync(ask, '#!/bin/sh\nprintf "%s\\n" "$BUGRAIL_SSH_PASSWORD"\n', { mode: 0o700 });
const { bin, args } = parseSshCommand(SSH_COMMAND);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0', BUGRAIL_SSH_PASSWORD: SSH_PASSWORD } as unknown as NodeJS.ProcessEnv;
const ssh = (cmd: string) => ['-T', '-o', 'NumberOfPasswordPrompts=1', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', ...args, cmd];

// Shared by every remote script. `s` is sudo; the password is the line after `read`.
const PRELUDE = `IFS= read -r PW
${SSH_PASSWORD}
set -euo pipefail
s() { printf '%s\\n' "$PW" | sudo -S -p '' "$@"; }
B=/opt/bugrail; NG=/etc/nginx/sites-available/${a.site}; UNIT=/etc/systemd/system/bugrail.service; DB=/var/lib/bugrail/server.db; HOST=${a.host}
say() { echo "  $*"; }
wait200() { for i in $(seq 60); do [ "$(curl -s -o /dev/null -m 3 -w '%{http_code}' "$1")" = 200 ] && return 0; sleep 1; done; return 1; }
old_back() {
  s systemctl disable --now bugrail-backup.timer >/dev/null 2>&1 || true
  s systemctl stop bugrail || true
  s cp $B/rollback/bugrail.service $UNIT; s cp $B/rollback/nginx.conf $NG
  s systemctl daemon-reload; s nginx -t 2>/dev/null; s systemctl reload nginx; s systemctl enable --now bugrail 2>/dev/null
  wait200 http://127.0.0.1:3001/ || say "the old app does not answer yet"
  say "old app: $(systemctl is-active bugrail)"
}
`;
function remote(script: string): boolean {
  return spawnSync(bin, ssh('bash -s'), { input: `${PRELUDE}${script}\n`, stdio: ['pipe', 'inherit', 'inherit'], env }).status === 0;
}
function must(script: string, what: string) { if (!remote(script)) { console.error(`FAILED: ${what}`); process.exit(1); } }
const sha = async (f: string) => { const h = createHash('sha256'); for await (const c of createReadStream(f)) h.update(c as Buffer); return h.digest('hex'); };
async function upload(file: string, to: string) {
  const want = await sha(file);
  const code = await new Promise<number | null>((ok) => {
    const p = spawn(bin, ssh(`umask 077; cat > ${to} && echo "${want}  ${to}" | sha256sum -c --quiet -`), { env, stdio: ['pipe', 'inherit', 'inherit'] });
    p.on('close', ok); p.stdin.on('error', () => {}); createReadStream(file).pipe(p.stdin);
  });
  if (code !== 0) throw new Error(`upload of ${to} failed`);
}
const local = (argv: string[]) => { const r = spawnSync('bun', argv, { stdio: ['ignore', 'pipe', 'inherit'], env: process.env, maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`${argv[0]} failed: ${String(r.stdout).slice(-400)}`); return String(r.stdout); };
const deployFile = (n: string) => readFileSync(resolve(import.meta.dir, '../../deploy', n), 'utf8');

// Checks that must hold before anything is switched. The two greps pin the nginx lines the switch edits.
const CHECK = `
s true || { echo "sudo refused the password"; exit 1; }; say "sudo works"
[ "$(uname -m)" = x86_64 ]; say "free disk: $(df -h --output=avail /opt | tail -1 | tr -d ' '), free memory: $(free -m | awk 'NR==2{print $7}') MB"
[ "$(df --output=avail -k /opt | tail -1)" -gt 3000000 ] || { echo "less than 3 GB free"; exit 1; }
s nginx -t 2>/dev/null; say "nginx config is valid"
say "service: $(systemctl is-active bugrail) $(grep -m1 ExecStart= $UNIT)"
if grep -q /opt/bugrail $UNIT; then say "the new app is already live"; else
  [ "$(grep -c 'try_files $uri $uri/ /index.html;' $NG)" = 1 ] || { echo "nginx file is not as expected"; exit 1; }
  grep -q 'proxy_pass http://127.0.0.1:3001;' $NG; say "nginx file is as expected"; fi
if [ -L $B/current ]; then say "prepared: $(cat $B/current/REVISION)"; else say "prepared: nothing yet"; fi
`;

if (step === 'check') must(CHECK, 'check');

else if (step === 'prepare') {
  if (!a.package || !a.node || !existsSync(a.package) || !existsSync(a.node)) { console.error('--package and --node are required'); process.exit(2); }
  const rev = String(spawnSync('tar', ['-xzOf', a.package, './REVISION']).stdout).trim();
  if (!/^[0-9a-f]{40}$/.test(rev)) { console.error('the package has no REVISION'); process.exit(2); }
  must(`${CHECK}
! grep -q /opt/bugrail $UNIT || { echo "already live: use a later release step"; exit 1; }
s install -d -o "$(id -un)" -m 755 $B; mkdir -p $B/releases $B/node $B/incoming; chmod 700 $B/incoming
s install -d -m 700 /etc/bugrail
s install -d -o "$(id -un)" -m 750 /var/lib/bugrail /var/backups/bugrail
s test -s /etc/bugrail/bugrail.env || { t=$(mktemp); printf 'SESSION_PASSWORD=%s\\nBUGRAIL_DB_PATH=%s\\nBUGRAIL_TRUSTED_PROXY=1\\n' "$(openssl rand -hex 32)" "$DB" > $t; s install -m 600 $t /etc/bugrail/bugrail.env; rm -f $t; }
say "folders and settings are ready"`, 'prepare folders');
  console.log('  uploading'); await upload(a.node, '/opt/bugrail/incoming/node.tar.xz'); await upload(a.package, '/opt/bugrail/incoming/app.tgz');
  must(`tar -xJf $B/incoming/node.tar.xz -C $B/node --strip-components=1
R=$B/releases/${rev}; rm -rf "$R.new"; mkdir "$R.new"; tar -xzf $B/incoming/app.tgz -C "$R.new"; mkdir -p "$R.new/.next/cache"
[ ! -e "$R" ] || rm -rf "$R"; mv "$R.new" "$R"; ln -sfn "$R" $B/current; rm -f $B/incoming/*
say "node $($B/node/bin/node -v), release ${rev.slice(0, 7)}"
# Start it once on a spare port with an empty throwaway database, then stop it.
T=$(mktemp -d); cd $B/current
SESSION_PASSWORD=$(openssl rand -hex 32) BUGRAIL_DB_PATH=$T/t.db NODE_ENV=production nice -n 10 $B/node/bin/node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3901 > $T/log 2>&1 & P=$!
if wait200 http://127.0.0.1:3901/login; then say "trial start works, memory $(($(ps -o rss= -p $P) / 1024)) MB"; else tail -20 $T/log; kill $P; exit 1; fi
kill $P; wait $P 2>/dev/null || true; rm -rf "$T"
say "old app: $(systemctl is-active bugrail), untouched"`, 'prepare');
  console.log('PREPARED');
}

else if (step === 'cutover') {
  must(`${CHECK}
! grep -q /opt/bugrail $UNIT || { echo "already live"; exit 1; }
test -s $B/current/REVISION; s test -s /etc/bugrail/bugrail.env
mkdir -p $B/rollback; cp $UNIT $B/rollback/bugrail.service; cp $NG $B/rollback/nginx.conf; say "old settings kept in $B/rollback"`, 'nothing was changed');
  const t0 = Date.now(); const secs = () => `${Math.round((Date.now() - t0) / 1000)}s`;
  const giveUp = (e: unknown) => { console.error(`FAILED: ${(e as Error).message}\nputting the old app back`); remote('old_back'); process.exit(1); };
  let dump = '';
  try {
    if (!remote('s systemctl stop bugrail; say "old app stopped: nothing can be written now"')) throw new Error('stop');
    dump = a.dump ? resolve(a.dump) : resolve(import.meta.dir, `../../data/mongo-cutover-${new Date().toISOString().slice(0, 16).replace(/\D/g, '')}`);
    if (!a.dump) local(['scripts/extract-mongo.ts', '--out', dump]);
    const work = `${dump}/server.db`;
    if (existsSync(work)) throw new Error(`${work} exists`);
    const src = ['--from-json', `${dump}/kv.json`]; const seen = existsSync(`${dump}/notif_seen.ndjson`) ? ['--notif-seen', `${dump}/notif_seen.ndjson`] : [];
    local(['scripts/migrate-kv-to-turso.ts', ...src, ...seen, '--db', work]);
    console.log(`  verify: ${local(['scripts/verify-migration.ts', ...src, '--db', work]).trim().split('\n').at(-1)}`);
    const { connect } = await import('@tursodatabase/database');
    const single = join(dir, 'server.db'); const db = await connect(work, { readonly: true }); await db.exec(`VACUUM INTO '${single}'`); await db.close?.(); // one file, no -wal
    await upload(single, '/opt/bugrail/incoming/server.db');
    console.log(`  data copied after ${secs()}`);
  } catch (e) { giveUp(e); }
  const unit = Buffer.from(deployFile('bugrail.service')).toString('base64'), bs = Buffer.from(deployFile('bugrail-backup.service')).toString('base64'), bt = Buffer.from(deployFile('bugrail-backup.timer')).toString('base64');
  const ok = remote(`trap 'echo "  failed: putting the old app back"; sudo -k; old_back; exit 1' ERR
put() { t=$(mktemp); printf %s "$1" | base64 -d > $t; s install -m 644 $t "$2"; rm -f $t; }
for f in $DB $DB-wal $DB-shm; do if [ -e $f ]; then mv $f $f.before-$(date +%Y%m%d%H%M%S); fi; done
mv $B/incoming/server.db $DB; chmod 640 $DB
put ${unit} $UNIT; put ${bs} /etc/systemd/system/bugrail-backup.service; put ${bt} /etc/systemd/system/bugrail-backup.timer
s systemctl daemon-reload; s systemctl enable bugrail 2>/dev/null; s systemctl start bugrail
wait200 http://127.0.0.1:3001/login || { s journalctl -u bugrail -n 20 --no-pager; false; }
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/sync/pull)" = 401 ]
say "new app runs on port 3001"
t=$(mktemp)
sed -e 's#^\\( *\\)try_files $uri $uri/ /index.html;#\\1proxy_pass http://127.0.0.1:3001;\\n\\1proxy_http_version 1.1;\\n\\1proxy_set_header Host $host;\\n\\1proxy_set_header X-Forwarded-For $remote_addr;\\n\\1proxy_set_header X-Forwarded-Proto $scheme;\\n\\1proxy_read_timeout 120s;#' -e 's#$proxy_add_x_forwarded_for#$remote_addr#' $NG > $t
s install -m 644 $t $NG; rm -f $t
s nginx -t 2>/dev/null; s systemctl reload nginx; sleep 1
H="curl -sk -m 10 -o /dev/null -w %{http_code} --resolve $HOST:443:127.0.0.1"
[ "$($H https://$HOST/login)" = 200 ]; [ "$($H https://$HOST/api/sync/pull)" = 401 ]; [ "$($H https://$HOST/sw.js)" = 200 ]
say "nginx sends every page to the new app"
s systemctl enable --now bugrail-backup.timer 2>/dev/null; s systemctl start bugrail-backup.service; say "first backup: $(ls /var/backups/bugrail | tail -1)"
say "memory $(($(ps -o rss= -p $(systemctl show bugrail -p MainPID --value)) / 1024)) MB, $(free -m | awk 'NR==2{print $7}') MB free"`);
  if (!ok) { console.error('NOT RELEASED. Check that the old app answers.'); process.exit(1); }
  const get = async (p: string) => (await fetch(`https://${a.host}${p}`, { redirect: 'manual', ...(a.insecure ? { tls: { rejectUnauthorized: false } } : {}) } as RequestInit)).status;
  if (!a.insecure) console.log(`  from outside: login ${await get('/login')}, data without login ${await get('/api/sync/pull')}`);
  console.log(`RELEASED, users could not work for ${secs()}`);
}

else if (step === 'rollback') must(`test -s $B/rollback/bugrail.service; test -s $B/rollback/nginx.conf; old_back; say "the new app's data stays in $DB"`, 'rollback');

else { console.error('step: check | prepare | cutover | rollback'); process.exit(2); }
