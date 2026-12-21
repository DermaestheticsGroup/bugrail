# ADR-007: Port the legacy app's later features and migrate its real data

## Status

Accepted (2026-12-22)

## Date

2026-12-22

## Context

The legacy app (`qa-app/` on MongoDB) kept changing after `web/` was planned: approval of test results, SLA levels and due dates, a close permission, custom roles, Report QA, bug import. Its MongoDB holds JSON blobs in one `kv_store` collection, and gate G4 (a migration check on a real dump) had never been run. The legacy app is also known to have bugs, so a straight copy was not wanted.

## Decision

- **Extraction.** `web/scripts/extract-mongo.ts` reads MongoDB over SSH through the legacy app's own `db.js`. The database credential stays on the server and nothing is written there. Output goes to the gitignored `data/` with mode 0600. Login sessions are skipped.
- **Migration.** The existing `migrate-kv-to-turso.ts` is extended instead of written again. `verify-migration.ts` exports the result back and compares every field.
- **Duplicate codes.** The legacy app gave the same number to several records. The first keeps it, the others get a new one, listed in the report. Moving a file to another workspace does the same.
- **Approval** is stored as insert-only `tc_events` (`run`, `review`), so two offline reviewers cannot erase each other. "Waiting" means Passed without a decision on the latest run.
- **Levels** are a synced table, `bug_levels`. The due date is report time + the priority's SLA, in WIB.
- **Priority and due date** belong to whoever holds `bugreport_priority`. The server keeps the stored values when someone else sends a row, instead of refusing it: devices send whole rows, and a refusal would block an unrelated edit made offline.
- **Closing** needs `bugreport_close`, checked on the server. Required notes and evidence are checked in the client only.
- **Linked test case.** When its last open bug is Resolved or Closed, the server marks it Passed with that evidence. It runs on the server because the person closing a bug often may not edit test cases, and because two devices must agree on which bug was last.
- **Not ported.** The "server down" popup (the app works offline) and "Entry" drafts.

### New endpoints: request cost

| Endpoint | Calls per session | Cache | Cost per 1M calls |
|---|---|---|---|
| `PUT /api/notif-seen` | one per bell open | none, a write | one single-row update each; about 1M row writes |
| `/api/admin/roles`, `/api/admin/workspaces` | a few, admin only | `no-store`, per user | one to three small queries each |

Nothing polls. The bell position and the approval switch travel in the existing config response, fetched once per launch.

## Alternatives Considered

### Dump MongoDB with `mongodump` through a tunnel
Needs the database credential on a laptop and the tools on both ends. Rejected.

### Copy the legacy behaviour exactly, bugs included
Easier to compare, but keeps defects the users already report. Rejected; the differences are listed below.

### Refuse a row that changes priority without permission
Simpler, but turns an offline title edit into a rejected write. Rejected.

## Consequences

- G4 has been run on a real dump: counts match and the field comparison passes. The dump must be taken again at cutover.
- People see new numbers on the renumbered records. The migration report lists them.
- `pm_ba` can no longer move a bug's status, only its priority and due date, as in the legacy app.

### Defects fixed on the way

| Defect | Where | Now |
|---|---|---|
| Bulk priority left the due date empty, so the bug was never overdue | legacy | filled from the SLA |
| Dates taken in UTC: work before 07:00 WIB counted as the day before | both | WIB everywhere |
| Hyperlinked evidence cells lost their address on import | legacy | the address is kept |
| Duplicate record numbers | legacy | renumbered |
| One-line fields dropped line breaks on save (309 migrated bugs have multi-line test data) | `web/` | multi-line field |
| Restoring a backup failed on history written by others | `web/` | skipped and counted |
| Steps showed HTML tags in the test case form | `web/` | plain lines |
| Row actions were cut off in wide tables | `web/` | the column stays in view |
| 9 known vulnerabilities (Next.js, ws, semver) | `web/` | patched, `bun audit` clean |
