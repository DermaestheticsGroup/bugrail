# Cutover and operations runbook

For the person doing the cutover. Spec: `docs/superpowers/specs/2026-10-13-bugrail-local-first-design.md` (Operations, Cutover). Decision record: `docs/adr/ADR-005-cutover-and-operations.md`.

Do not start before gate G6 (`docs/parity-checklist.md`, ticked by a QA lead) and gate G4 on a real production dump. G4 passed on a real dump on 2026-12-22 (ADR-007); repeat it on the final dump. G6 is open.

## Rehearse the migration locally

Read-only on the server. Everything lands in `data/`, which is gitignored and holds real user records: do not share it. From `web/`, with the VPN on:

1. `bun --env-file=<file with SSH_COMMAND, SSH_PASSWORD> scripts/extract-mongo.ts --check`, then again without `--check`. Add `--restore mongodb://127.0.0.1:27018/bugrail_legacy` to load it into a local `mongod`.
2. `bun scripts/migrate-kv-to-turso.ts --from-json ../data/mongo/kv.json --notif-seen ../data/mongo/notif_seen.ndjson --db ../data/bugrail.db`. The target must not exist yet.
3. `bun scripts/verify-migration.ts --from-json ../data/mongo/kv.json --db ../data/bugrail.db` exits 0 when every field matches.
4. To look at it, serve a **copy** of `data/bugrail.db` (`BUGRAIL_DB_PATH`). Browser check: `scripts/legacy-port-e2e.cjs`, which writes data.

## Build the release package

The VM has too little memory for `next build`, and other apps use its Node. The package is built on a developer machine and brings its own Node 24. From a clean export of `main` (`git archive`), so no `.env` can slip in:

1. In `web/`: `bun install --frozen-lockfile && bun run build`.
2. In a new folder: `package.json` and `bun.lock`, then `bun install --frozen-lockfile --production --os linux --cpu x64`. Add `next.config.ts`, `tsconfig.json`, `public/`, `scripts/backup.mjs`, `.next/` without `cache`, and a file `REVISION` with the full commit hash.
3. `tar --no-xattrs --exclude '*musl*' -czf <package>.tgz -C <folder> .`
4. Download `node-v24.*-linux-x64.tar.xz` from nodejs.org and check it against `SHASUMS256.txt`.

## Cutover

One tool, `web/scripts/release-vm.ts`, run from `web/` with the VPN on. Every step takes the same start:

`bun --env-file=<file with SSH_COMMAND, SSH_PASSWORD> scripts/release-vm.ts <step> --site <file in nginx sites-available> --host <public host name>`

| Step | Users notice | What it does |
|---|---|---|
| `check` | nothing | read-only: sudo, disk, nginx file, running service |
| `prepare --package <tgz> --node <tar.xz>` | nothing | puts the release, Node 24, settings and empty data folders in place, and starts the app once on port 3901 as a trial |
| `cutover --yes` | a few minutes without BugRail | stops the old app, copies and verifies the data, starts the new app on port 3001, points nginx at it, takes the first backup |
| `rollback --yes` | a short interruption | old service and nginx file back |

1. `check`, then `prepare`.
2. Announce the write freeze. Ask people to close BugRail tabs.
3. `cutover --yes`. If any part fails, it puts the old app back by itself.
4. Smoke test: 2 browsers, 1 device that goes offline and syncs after, 1 vendor account that sees only its own workspace. Everyone signs in again with the old password.
5. Lift the freeze.

The old app stays in `/opt/qa-monitor` and its MongoDB is not changed. New files: `/opt/bugrail` (release, Node, old settings in `rollback/`), `/etc/bugrail/bugrail.env` (created with a random `SESSION_PASSWORD`), `/var/lib/bugrail`, `/var/backups/bugrail`.

The copied data stays on the developer machine in `data/mongo-cutover-<time>/` (gitignored, real user records).

Not built yet: a step that updates a server already on the new app. `prepare` and `cutover` refuse to run there.

## Rollback (within 48 hours)

1. `rollback --yes`. The old app returns with the data it had at the freeze.
2. Work done in the new app after the cutover is **not** in the old app. It stays in `/var/lib/bugrail/server.db`. To carry it back, announce a freeze and run `scripts/export-turso-to-kv.ts` on a copy of that file with `--original <kv.json of the cutover>`; its `--to-mongo --yes` overwrites `kv_store` and has not been run against a real MongoDB.
3. Browsers keep their local database. Clear site data in each browser before a second cutover.

## Restore a backup

Backups are `/var/backups/bugrail/server-YYYYMMDD.db`, kept 14 days, verified with `PRAGMA integrity_check` when written.

1. `sudo systemctl stop bugrail`
2. Keep the damaged file: `mv /var/lib/bugrail/server.db /var/lib/bugrail/server.db.bad` (also move `server.db-wal` if present).
3. `cp /var/backups/bugrail/server-YYYYMMDD.db /var/lib/bugrail/server.db`
4. `sudo systemctl start bugrail`
5. Know what a restore does to clients. Pulled rows never go back through a client's outbox, and `pushOutbox` clears an entry once the server accepts it, so rows a client synced after the backup was taken are **not** pushed again. Clients also keep a pull cursor, which can sit ahead of the restored server's sequence numbers. After restoring an older backup, each client must start from a fresh pull, and anything it wrote after the backup is gone from the server.
6. Before clearing a client's site data, check it has nothing unsent (the sync badge says "up to date"); if it does, let it sync first or export it with the Import/Export screen backup. Clear site data only on clients where discarding the post-backup rows is intended.
7. This restore path has not been rehearsed with real clients.

## Retire (after 2 stable weeks)

Final `mongodump`, then stop MongoDB and delete `/opt/qa-monitor`, `qa-app/` and `server/`.

## Operating notes

- Logs: `journalctl -u bugrail -f`.
- Env changes: edit `/etc/bugrail/bugrail.env`, `sudo systemctl restart bugrail`.
- The login rate limit is in memory: a restart clears it, and a second instance would not share it. Run one instance.
- Update clients: a deploy changes the service worker; open tabs pick it up on the next navigation.
