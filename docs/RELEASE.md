# Release process

How a change reaches schools (AUD-003): the CI gate, branch protection, versions and tags, the changelog, the order of migrations and deploys, and rollback. Hosting and environments: [HOSTING.md](HOSTING.md). Migrations in depth: [OPERATIONS.md › Migrations](OPERATIONS.md#migrations).

**Status (2026-12-05):** the workflows and scripts below are in the repositories but have **never run on GitHub** (the branches are not pushed yet), branch protection is **off**, and there is no registry or deploy job yet (D-42). Owner actions are at the end.

## Rules

1. Nothing reaches `main` (backend) or `master` (frontend) except through a pull request whose required checks are green.
2. Nothing is deployed that is not a tagged commit built by CI: no build from a developer machine, nothing uncommitted.
3. Staging and production run the **same image digest**; staging first.
4. Every migration is backwards compatible with the previous release (expand, then contract one release later), so a rollback never needs a schema rollback.
5. A dependency with a high or critical advisory blocks the merge, unless a reviewed exception with an expiry is in `audit-allowlist.json`.

## The CI gate

Backend `.github/workflows/ci.yml` (every push to `main`, every pull request, on demand). Node comes from `.nvmrc` (24); the test matrix also runs 22, the oldest version `engines` allows. Actions are pinned by commit SHA (verified against their release tags on 2026-12-05) and the token is read-only.

| Required check | What it runs (as a developer can run it locally) |
|---|---|
| Static checks | `npm ci`, `npm run test:unit` (unit tests, seconds), `npx prettier --check .`, `npm run lint`, `node scripts/lint-migrations.js`, migration drift (`npx drizzle-kit generate` for both sets must produce nothing), `npm run docs:endpoints` must leave `docs/ENDPOINTS.md` unchanged |
| Lint and test (Node 22), (Node 24), (Node 24, API as least-privilege role) | `npm test`: the end-to-end suite on embedded PostgreSQL 18 and in-memory MongoDB, with a Redis service for the BullMQ suite; the third leg with `TEST_DB_ROLE=app` |
| Dependency audit | `node scripts/audit-check.js --level high` (below) |
| Backup and restore drill | `npm run backup:drill -- --pg-bin /usr/lib/postgresql/18/bin` with PostgreSQL 18 from the PostgreSQL apt repository and the MongoDB Database Tools: backup, wipe, restore, region move, environment guard ([OPERATIONS.md › The restore drill](OPERATIONS.md#the-restore-drill)) |
| Docker images | Builds the `api`, `worker` and `backup` targets with `APP_VERSION` = the commit and checks their contents |
| Compose files | Both compose files parse |

Frontend `.github/workflows/ci.yml`: **Typecheck, lint and build** (`npm ci`, `npx tsc -b`, `npm run lint`, `npx vite build`, tests once a `test` script exists), **Dependency audit** (`node scripts/audit-check.js --level high`), **Web image** (the nginx image with its headers and SPA fallback checked over HTTP).

Locally verified on 2026-12-05 from a clean `npm ci` in both repositories: Prettier, ESLint, the migration linter, migration drift, the endpoint list, both dependency audits, the frontend typecheck, lint (0 errors) and build. Docker is not installed on the development machine, so the image and compose jobs have not been run (CI runs them on the first push).

### Dependency audit and exceptions

`scripts/audit-check.js` (the same file in both repositories) runs `npm audit` over **all** dependencies (development tools run in CI too) and fails on any advisory at `--level` (high) or above that is not in `audit-allowlist.json`, on an allowlist entry whose `expires` date has passed, and when `npm audit` itself fails. An entry nothing needs any more is reported so the list shrinks.

To clear a failure: update the dependency (`npm audit fix`, or a newer version of the direct dependency that pulls the fixed one; run the tests). Only if no fixed version exists, add an entry after checking the advisory cannot be reached in this product:
```json
{ "id": "GHSA-xxxx-xxxx-xxxx", "package": "name", "reason": "no fixed version yet; only used by the CSV export, which never parses user input", "expires": "2027-02-28" }
```
At most 90 days ahead; the entry is reviewed in the pull request that adds it. Today both allowlists are empty: the 2026-12-05 upgrades (backend mongoose 9.13, multer 2.5, nodemailer 10.6, body-parser 2.4, ws 8.23, follow-redirects 1.16.3, cross-spawn 7.1.2; frontend react-router 7.18.7) cleared every high and critical advisory. Ten moderate advisories remain in the backend (drizzle-kit's bundled esbuild, used only to generate migrations; exceljs → archiver → glob), below the blocking level; Dependabot proposes updates weekly.

## Branch protection

Enabled by the owner after the first push, with a `gh` signed in as a repository admin:
```sh
sh scripts/setup-github-protection.sh <owner>/School-Backend      # main
sh scripts/setup-github-protection.sh <owner>/School-Frontend     # master (the script lives in the backend repository)
#   --require-review   once there is a second maintainer (one approval; GitHub does not let authors approve their own PR)
#   --checks "A;B"     if the CI job names change (the defaults are the checks listed above)
#   --dry-run          print what would be sent
```
It sets: required status checks (the jobs above; branches up to date before merging), a pull request before merging, linear history, conversation resolution, no force pushes, no deletion, administrators included; and turns on Dependabot alerts and security updates. Secret scanning and push protection are already on (public repositories).

Check it any time with `sh scripts/check-github-protection.sh <owner>/<repo>`; `.github/workflows/repo-protection.yml` runs the same check weekly for both repositories (with a `REPO_ADMIN_TOKEN` secret it also checks force pushes, deletion, linear history and admin enforcement; without it, protection and the required checks only).

## Versions, tags and the changelog

- **Version:** calendar versions `vYYYY.MM.N` (`v2026.12.1` is the first release of December 2026; `N` restarts each month). The backend and frontend commits that go out together get the same tag. `package.json` versions are not used.
- **Tag:** an annotated tag on the merged commit of `main` / `master`, after its checks are green: `git tag -a v2026.12.1 -m "v2026.12.1" && git push origin v2026.12.1`. Tags are never moved; a fix is the next version.
- **Image:** the image tag is the version; `APP_VERSION` is the commit SHA (on every log line, in the OCI labels, in the web app's `/version.json`). Staging and production pull by **digest**.
- **Changelog:** the GitHub release of the tag, generated from the merged pull requests and then edited, in this order:
  ```
  ## v2026.12.1
  For schools: what changed, in their words
  Migrations: 0060_x (expand), 0061_y (contract of 0058) - platform / school
  Settings: new or changed environment variables
  Manual steps: anything an operator must do (data migrations, re-grants, index sync)
  Backend <sha> · Frontend <sha>
  ```
  A release with a manual step or a contract migration says so in its first line.

## Releasing

**Order of migrations.** Always the platform registry first, then the schools (`npm run db:migrate` does both, in that order, one school at a time; it stops at the first failing school). On staging and production run a **canary** school first: `npm run db:migrate -- --only <CANARY>`, then everything. `npm run db:migrate -- --status` must show every school `current` before the new code serves traffic; the API refuses a school whose schema is behind (`TENANT_SCHEMA_CHECK=refuse`). Each school's migration is one transaction under an advisory lock with lock and statement time limits, so a failure leaves that school on its previous version.

**Order of deploys.** Backup or provider snapshot → `migrate` (expand) → worker → API (rolling: old and new instances overlap, which is why migrations are expand-only) → web app → smoke test. Contract migrations (dropping what the previous release still used) ship one release later.

Steps:
1. Merge the pull requests; wait for green checks on `main` and `master`.
2. Tag both repositories (`vYYYY.MM.N`); CI builds the images (a registry and a deploy job are still to be added, D-42).
3. **Staging** (`APP_ENV=staging`): take a backup or snapshot; run the `migrate` one-off with the new image (canary first); deploy worker, API, web; `node scripts/smoke-test.js https://<staging api> --version <sha>` with `SMOKE_EMAIL`/`SMOKE_PASSWORD` of a synthetic account in the canary school; `npm run db:migrate -- --status`.
4. **Production** (`APP_ENV=production`), after approval: the same steps with the same digest; watch the 5xx rate, `school_tenant_schemas_behind` and the logs for 30 minutes.
5. Publish the GitHub release notes (the changelog).

## Rollback

- **Code:** redeploy the previous image digest (worker, API, web) and run the smoke test. The schema stays: the previous release runs on it because the migration was expand-only.
- **A migration failed:** the failing school's transaction rolled back, it stays on the previous version and the API refuses it (503) until fixed; other schools may already be migrated, which the previous code tolerates. Fix forward with a new migration, or redeploy the previous code and leave the schools as they are.
- **Data damaged** (a bad data migration, an operator mistake): restore the affected school from the portable backup (`npm run restore -- <dir> <CODE>`) or the provider's point-in-time restore ([OPERATIONS.md › Restore](OPERATIONS.md#restore)). A restore is never used to undo a deploy.
- **Hotfix:** a branch from the tag, a pull request into `main` (same checks), the next version tag; there are no release branches.

## Owner actions

1. Push both repositories; open the Actions tab and confirm the first CI runs are green (fix what the first real run finds: runner images change).
2. Run `scripts/setup-github-protection.sh` for both repositories (above); then `scripts/check-github-protection.sh`.
3. Optionally add a `REPO_ADMIN_TOKEN` secret (fine-grained token with "Administration: read" on both repositories) for the weekly protection check.
4. Choose an image registry and host (HOSTING.md) so that a release workflow can push images and deploy to staging.
