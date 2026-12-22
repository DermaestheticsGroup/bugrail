# ADR-011: The VM gets a prebuilt release beside the old app

## Status

Accepted (2026-12-22). Replaces the manual workflow and the in-place build of [ADR-005](ADR-005-cutover-and-operations.md); its backup and single-instance decisions stay.

## Date

2026-12-22

## Context

ADR-005 assumed the VM could take Node 24 and Bun, build `web/` in the old checkout and be deployed from GitHub Actions. A look at the server showed otherwise: about 0.5 GB of free memory, a system Node 22 shared with other apps, no Bun, and a checkout that follows another repository. The workflow has no server host setting, so it fails. nginx serves the old app's files itself, which the old runbook did not cover.

## Decision

- Build on a developer machine and ship a Linux package with its own Node 24 to `/opt/bugrail`. The old checkout is not touched.
- Keep the service name `bugrail` and port 3001. The new app listens on 127.0.0.1 only, behind the existing nginx and certificate.
- nginx sends every path to the app, and sets `X-Forwarded-For` to the caller's address instead of appending, because the login limit trusts its first entry.
- `web/scripts/release-vm.ts` does check, prepare, cutover and rollback. A failed cutover restores the old service and nginx file by itself.
- Data is copied and verified on the developer machine during the freeze, then uploaded as one file.
- Remove `deploy.yml` and `deploy-web.yml`: the first failed on every push, the second would act on the wrong folder.

## Alternatives Considered

### Build on the VM
Risks running out of memory next to other apps. Rejected.

### Upgrade the system Node
Could break the other apps on the server. Rejected.

### Docker
Not installed there, and one more thing to operate for one process. Rejected.

## Consequences

- A release needs a developer machine with VPN access; nothing deploys on merge.
- Rollback keeps the old data as of the freeze. Work done after the cutover has to be exported by hand.
- Updating a server that already runs the new app needs another step in the tool. It does not exist yet.
