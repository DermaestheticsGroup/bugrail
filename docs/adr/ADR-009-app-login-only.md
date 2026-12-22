# ADR-009: The app login is the only gate

## Status

Accepted (2026-12-22). Supersedes the Basic Auth part of [ADR-006](ADR-006-vercel-and-turso-cloud.md).

## Date

2026-12-22

## Context

ADR-006 put HTTP Basic Auth in front of the Vercel site, on top of BugRail's own login. Vercel is now the staging site where users confirm the new version before the VM release. They had to pass a shared browser password and then sign in, and the shared password had to be handed to every tester.

The app login was always the security boundary: every API route except login and logout answers 401 without a valid session, and pages hold no data until a session exists.

## Decision

Remove HTTP Basic Auth from the code, not only from the settings: `web/proxy.ts` only redirects anonymous page loads to `/login`. `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD` are no longer read.

`web/scripts/verify-deploy.sh` now checks that each data route refuses an anonymous caller.

## Alternatives Considered

### Unset the two variables and keep the code
Smallest change, but leaves an unused second login path to maintain. Rejected.

### Vercel Deployment Protection
Needs a Vercel account for every tester. Rejected.

## Consequences

- Testers sign in once, with their BugRail account.
- The login page is reachable by anyone who has the address, so account passwords are the only protection for staging data, which is a copy of production.
- The login limit (10 tries per email and 50 per address in 15 minutes) is in memory per function instance, so on Vercel it is best-effort (ADR-006). The VM runs one instance, where it holds.
- A new API route must call `requireUser()` itself, or go through `adminRoute` or `aiRoute`. Add it to `verify-deploy.sh`.
