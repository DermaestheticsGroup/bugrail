# ADR-007: Port the legacy app's later features and migrate its real data

## Status

Accepted (2026-12-22)

## Date

2026-12-22

## Context

The legacy app (`qa-app/` on MongoDB) kept changing after `web/` was planned: approval of test results, SLA levels and due dates, a close permission, custom roles, Report QA, bug import. Its MongoDB holds JSON blobs in one `kv_store` collection, and gate G4 (a migration check on a real dump) had never been run. The legacy app is also known to have bugs, so a straight copy was not wanted.

## Decision

- **Extraction.** `web/scripts/extract-mongo.ts` reads MongoDB over SSH through the legacy app's own `db.js`. The database credential stays on the server and nothing is written there. Output goes to the gitignored `data/` with mode 0600. Login sessions are skipped.
- **Migration.** The existing `migrate-kv-to-turso.ts` is extended instead of written again. `verify-migration.ts` applies the intentional changes to the source, exports the result back and compares every field exactly. Any difference fails it. Passwords are hashed, so they are not compared.
- **Duplicate codes.** The legacy app gave the same number to several records. The first keeps it, the others get a new one, listed in the report. Moving a file to another workspace does the same.
- **Approval** is stored as insert-only `tc_events` (`run`, `review`), so two offline reviewers cannot erase each other. "Waiting" means Passed without a decision on the latest run.
- **Levels** are a synced table, `bug_levels`. Only the admin role may rename or delete one, checked in the client and on the server. Others with `master` may add a level and change its order or SLA. The due date is report time + the priority's SLA, in WIB.
- **Priority and due date** belong to whoever holds `bugreport_priority`. The server keeps the stored values when someone else sends a row, instead of refusing it: devices send whole rows, and a refusal would block an unrelated edit made offline.
- **Closing** needs `bugreport_close`, checked on the server. Required notes and evidence are checked in the client only.
- **Linked test case.** When its last open bug is Resolved or Closed, the server marks it Passed with the attachment given on that move. It acts only when the same push moved the bug and the person can see the test case's file; `testcase_update` is not needed. The device writes the move and its event in one transaction and sends them in one batch. It runs on the server because the person closing a bug often may not edit test cases, and because two devices must agree on which bug was last.
- **Does not apply** (checked against legacy commit `e57cf02`):
  - *"Entry" draft bugs.* Switched off in the legacy app: `qa-app/js/bugreport.js:33` sets `AUTO_DRAFT: false`, and `draftFromTestCases`, the only code that creates a draft, returns at once because of it. The real dump has no draft among 442 bugs, and none in their history. The remaining draft code only handles drafts that already exist. Making a bug from a Failed test case by hand, which the legacy app uses instead, is ported.
  - *"Server down" popup.* It blocks the legacy app because that app must not run on browser data. `web/` is built to: edits are kept on the device and sent later, and the header shows the connection and sync state.

### Smaller decisions

| Topic | Decision | Reason |
|---|---|---|
| Vendor role | default permissions do not include QA status moves | as in the legacy defaults |
| Saved role permissions | a saved role replaces the default one whole | an unticked box must stay unticked |
| Linked auto-pass | needs an attachment on the status change; without one the test case stays exactly as it is, even if it has old evidence. While another linked bug is open, neither status nor evidence changes; a Closed attachment replaces the evidence only when none is open | old evidence of a Failed case shows the failure, not the fix, and one fixed bug does not explain a case that still fails because of another |
| Level rename and delete | admin role only | bugs store the level's name, and only an admin has every bug that uses it |
| Go-live gate | keyed on the severity's code, not its name | renaming a level must not change the verdict |
| Go-Live report | offers "all rounds" as well as one file | the legacy page forced a file choice |
| Bug import: status | a non-admin's bugs start at the first status | an import must not skip the status rules |
| Bug import: unknown values | priority and assignee are left empty with a note; severity becomes Medium | one bad cell should not block a sheet |
| Due date | kept in the bug's `extra` JSON | no schema change for a single optional field |
| Bell position | stored on the server | follows the user across devices |
| Backup restore | other people's history is skipped and counted | the server accepts history only from its author |
| Local data | under the gitignored `data/` | holds real user records |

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
| Bulk priority and bug import left the due date empty, so the bug was never overdue | legacy | filled from the SLA |
| Dates taken in UTC: work before 07:00 WIB counted as the day before | both | WIB everywhere |
| Hyperlinked evidence cells lost their address on import | legacy | the address is kept |
| Duplicate record numbers | legacy | renumbered |
| One-line fields dropped line breaks on save (309 migrated bugs have multi-line test data) | `web/` | multi-line field |
| Restoring a backup failed on history written by others | `web/` | skipped and counted |
| Steps showed HTML tags in the test case form | `web/` | plain lines |
| Row actions were cut off in wide tables | `web/` | the column stays in view |
| 9 known vulnerabilities (Next.js, ws, semver) | `web/` | patched, `bun audit` clean |
