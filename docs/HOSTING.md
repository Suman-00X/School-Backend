# Hosting

Where and how the product runs (AUD-018): the recommended production architecture for Indian schools, the three environments and the rules between them, database roles, and how to move the data from today's Singapore database to India. Day-to-day operation (processes, migrations, backups, logs) is in [OPERATIONS.md](OPERATIONS.md); releases in [RELEASE.md](RELEASE.md); the decisions behind this page are AR-W3O-4 to AR-W3O-7 in [DECISIONS.md](DECISIONS.md).

**Status (2026-12-05):** a recommendation. Nothing on this page has been created on any cloud account; the owner chooses the provider and creates the resources (the checklist at the end). Prices are **rough estimates** from list prices as known in late 2026, in US dollars per month, before taxes and discounts: check every number in the provider's calculator before budgeting.

## Contents

- [Today](#today)
- [Recommended production architecture (India)](#recommended-production-architecture-india)
- [Other providers](#other-providers)
- [Starting smaller: one server](#starting-smaller-one-server)
- [Environments](#environments)
- [Database roles](#database-roles)
- [Moving the data from Singapore to India](#moving-the-data-from-singapore-to-india)
- [Owner checklist](#owner-checklist)

## Today

- **PostgreSQL:** one Neon project in AWS Singapore (`aws-ap-southeast-1`). Neon has **no Indian region**: its regions page (last updated 2026-11-21) lists eight AWS regions (US East ×2, US West, Frankfurt, London, Singapore, Sydney, São Paulo), and Azure regions are closed to new projects. An API in India adds roughly 60–80 ms to every PostgreSQL round trip to Singapore, and the data sits outside India.
- **MongoDB:** an Atlas cluster (Atlas offers Mumbai `ap-south-1` and Hyderabad `ap-south-2` on AWS).
- **Files:** `STORAGE_DRIVER=local`, on the developer's laptop.
- **One data set** used from a laptop with development settings and, until now, the database **owner's** role. It holds demo schools with published default passwords and mock-gateway payments. It is the **development** environment from now on (mark it, below) and is **never** promoted to production: production starts from empty databases.

## Recommended production architecture (India)

One AWS region, **Asia Pacific (Mumbai) `ap-south-1`**, two availability zones. Hyderabad (`ap-south-2`) is the disaster-recovery region for backups.

```
                     app.<domain> / api.<domain>   (DNS; TLS certificates from ACM)
                                   │
                    Application Load Balancer (2 AZs, TLS, idle timeout 60 s)
                     │ /api, /files/signed, /health, /ready        │ everything else
          ┌──────────┴──────────┐                          ┌──────┴──────┐
          │ API  ×2 (Fargate)   │                          │ Web ×2      │  School-Frontend image
          │ 1 vCPU / 2 GB each  │                          │ 0.25 vCPU   │  (nginx, CSP, SPA fallback)
          └──┬───────┬───────┬──┘                          └─────────────┘
             │       │       │        Worker ×1 (Fargate, 0.5 vCPU / 1 GB): jobs, schedules
             │       │       │        migrate (one-off task per release, owner role)
   private subnets   │       │
   ┌─────────────────┴─┐ ┌───┴──────────────┐ ┌─────────────────────┐ ┌──────────────────────┐
   │ RDS PostgreSQL 18 │ │ MongoDB Atlas    │ │ ElastiCache (Redis  │ │ S3 files bucket      │
   │ Multi-AZ, PITR    │ │ AWS Mumbai, M10+ │ │ OSS / Valkey),      │ │ versioned, SSE-KMS,  │
   │ + RDS Proxy       │ │ private endpoint │ │ noeviction          │ │ private              │
   └───────────────────┘ └──────────────────┘ └─────────────────────┘ └──────────────────────┘
   Secrets Manager (app secrets) · CloudWatch Logs (180-day retention) · alarms
   Amazon SES Mumbai (SMTP) · an Indian DLT-registered SMS gateway (SMS_HTTP_URL)
   Backups: backup.yml (or an ECS scheduled task) → age-encrypted → S3 in ap-south-2,
            another AWS account, object lock; monthly restore drill
```

| Component | Choice | Settings that matter | Estimate (10 / 100 schools) |
|---|---|---|---|
| API | ECS Fargate service, 2 tasks of 1 vCPU / 2 GB (Chromium renders PDFs in-process) | `NODE_ENV=production`, `APP_ENV=production`, `TRUST_PROXY_HOPS=1`, rolling deploys, health check `/ready` | 60–80 / 120–250 (scale tasks with CPU) |
| Worker | ECS Fargate service, 1 task of 0.5 vCPU / 1 GB | `npm run worker`, `WORKER_METRICS_PORT` | 15–20 / 15–40 |
| Web app | The School-Frontend image as a second Fargate service behind the same load balancer (one domain, no CORS), or S3 + CloudFront | `API_UPSTREAM` unset (the balancer routes `/api`) | 10 / 10–20 |
| Load balancer | ALB, ACM certificate, HTTP→HTTPS redirect | idle timeout 60 s (below the API's 65 s keep-alive) | 20–25 |
| PostgreSQL | **RDS for PostgreSQL 18**, Multi-AZ, gp3 storage, automated backups (point-in-time restore) 14–35 days, deletion protection; **RDS Proxy** (or PgBouncer) in front for the API | One instance holds the registry and every `school_<code>` database (no per-branch database limit as on Neon). If RDS does not yet offer 18, use the newest it offers and set `POSTGRES_MAJOR` for the backup jobs to match | db.t4g.medium Multi-AZ ≈ 130–160 / db.m7g.large Multi-AZ ≈ 350–450 |
| MongoDB | **Atlas on AWS Mumbai**, dedicated tier (M10 to start), continuous cloud backup, private endpoint or VPC peering, IP access list without `0.0.0.0/0` | the app user from `npm run mongo:app-role` | 60–90 / 150–250 |
| Redis | ElastiCache (Redis OSS or Valkey), 1 primary + 1 replica, `maxmemory-policy noeviction`, TLS | `REDIS_URL=rediss://…` | 25–35 / 50–80 |
| Files | S3 `ap-south-1`, versioning, SSE-KMS (`S3_SSE=aws:kms`), Block Public Access, lifecycle for old versions; replication to `ap-south-2` | `STORAGE_DRIVER=s3`, `S3_BUCKET` | 2–5 / 10–25 |
| Secrets | AWS Secrets Manager (or SSM Parameter Store), injected into the task definitions | `JWT_SECRET`, `PLATFORM_JWT_SECRET`, `DATA_ENCRYPTION_KEY`, database strings, SMTP, SMS, Razorpay | 5 |
| Logs and alerts | CloudWatch Logs, 180-day retention (CERT-In), alarms on 5xx, `/ready`, queue depth; an uptime check | `ACCESS_LOG=stdout` | 10–40 / 30–80 |
| Email / SMS | Amazon SES in Mumbai (SMTP interface); an Indian DLT-registered SMS gateway | `EMAIL_DRIVER=smtp`, `SMS_DRIVER=http` | usage-based; SMS (₹0.12–0.25 a message) usually exceeds everything else and is passed through to schools |
| Backups | `.github/workflows/backup.yml` nightly (or the same command as an ECS scheduled task inside the VPC) to an S3 bucket in **another AWS account** in `ap-south-2` with object lock; monthly `restore-drill.yml` | [OPERATIONS.md › Backups](OPERATIONS.md#backups-and-restore) | 1–10 |
| **Total** | | | **≈ 350–500 / ≈ 900–1,400** a month, i.e. roughly 35–50 per school at 10 schools and 9–14 at 100 |

Why this shape:
- **Everything in India.** Schools and education departments ask where children's data is held; the DPDP Act allows transfers abroad today but contracts and state tenders often require India. All primary data, logs and backups stay in Mumbai/Hyderabad.
- **Managed, boring parts.** No servers to patch; every data store has provider point-in-time recovery under the portable backup.
- **Same artefacts as today.** The `api`, `worker` and `backup` Docker targets and the web image already exist and are checked by CI; nothing in the code is provider-specific (S3 API, SMTP, an HTTP SMS hook, standard PostgreSQL/MongoDB/Redis).
- **Network:** data stores in private subnets, reachable only from the tasks' security group; Atlas through a private endpoint. Operators reach the databases through a bastion/SSM session, never from laptops directly.
- **Scaling path:** add API tasks first; at a few hundred schools split PostgreSQL across two instances (the registry stores each school's connection string; `restore.js --relocate` and `school:create --database-url` already move or place a school), see OPERATIONS.md › connection budget.

## Other providers

The same shape fits any provider with Indian regions. Rough equivalents (estimates as above):

| | Azure (Central India, Pune; DR South India, Chennai) | Google Cloud (Mumbai `asia-south1`; DR Delhi `asia-south2`) | Neon + another host |
|---|---|---|---|
| Containers | Container Apps | Cloud Run (needs the worker as an always-on service, min instances 1) | any |
| PostgreSQL | Database for PostgreSQL Flexible Server, zone-redundant HA, PITR | Cloud SQL for PostgreSQL, HA, PITR | Neon: **no Indian region**; Singapore only nearby |
| MongoDB | Atlas on Azure (Central India / Pune) | Atlas on GCP (Mumbai / Delhi) | Atlas Mumbai |
| Redis | Azure Cache for Redis | Memorystore | Upstash (has `ap-south-1`) |
| Files | Blob Storage through an S3-compatible gateway, or S3 | Cloud Storage (S3 interoperability, `S3_ENDPOINT`) | S3 / R2 |
| Fit | Good if the owner already uses Microsoft 365 / Azure credits | Good with Google credits | Keeps today's Neon only if Singapore is accepted for the data |

Consolidating MongoDB's collections into PostgreSQL (audit log, notifications, file metadata) would remove one data store, one backup target and 60–250 a month; it is a code change, not part of this page (AUD-175).

## Starting smaller: one server

For a pilot of up to about 10–20 schools: one VM in Mumbai (Lightsail or EC2, 4 vCPU / 8 GB, ≈ 40–70 a month) running `docker-compose.prod.yml` (Caddy with automatic TLS, PostgreSQL 18, MongoDB 8, Redis, the scheduled `backup` service), with `BACKUP_UPLOAD_COMMAND` copying encrypted backups to S3 in another account. No high availability: a host failure means restoring onto a new host (the drill's numbers below apply). Move to the managed architecture before the number of schools makes an outage of a few hours unacceptable.

## Environments

| | Development | Staging | Production |
|---|---|---|---|
| Purpose | Writing and trying code | The release candidate on production-shaped infrastructure: migrations, smoke tests, restore drills | Schools |
| Where | A laptop: `npm run dev:memory` / `dev:demo` (throwaway), `docker compose up` (local containers), or the existing Neon/Atlas project | Its **own** cloud account/project, same architecture, smallest sizes (1 API task, single-AZ database) | Its own cloud account/project (above) |
| Data | Demo and synthetic data only (`school:seed-demo`, `dev:demo`) | Synthetic schools seeded by `school:seed-demo` and a canary school; never a copy of production | Real schools only; started empty |
| Settings | `NODE_ENV=development` (APP_ENV defaults to `development`) | `NODE_ENV=production`, `APP_ENV=staging` | `NODE_ENV=production`, `APP_ENV=production` (the default with `NODE_ENV=production`) |
| Database marker | `school_environment=development` (or none) | `school_environment=staging` | `school_environment=production` |
| Credentials | The developer's | CI/release job and operators | Release job and named operators only, from the secret store; never on a laptop |
| Payments, messages | Mock gateway, console email/SMS | Razorpay **test** keys, a sandbox SMTP/SMS or allow-listed recipients | Live keys, real SMTP/SMS |

**The guard (built, AUD-018).** Each platform database carries its environment in its comment, `school_environment=<name>`, set once by its owner with `npm run db:environment -- --set <name>` (which requires `APP_ENV` to be the same name). At start-up the API, the worker, the seeders and the data migrations compare it with their `APP_ENV`:
- a database marked for another environment stops the process: development code (a laptop's `npm run dev`, `school:seed-demo`) cannot run against the production database, and a production process cannot start against the development project;
- staging and production also refuse an **unmarked** database, so a new production database is marked deliberately before the first start (`docker-compose.prod.yml`'s `migrate` job marks the database it created itself, with `--ensure`);
- `db:migrate` and `restore` refuse a database marked for another environment too, but accept an unmarked or missing one (an empty server);
- staging and production refuse to run the API or worker as the database owner (`DATABASE_URL` whose role ends in `_owner`, as Neon names owners, or equals `POSTGRES_ADMIN_URL`'s role): pasting the development project's strings into production fails at start-up for that reason as well.

The marker is not part of a dump, so a restored copy starts unmarked; an in-place restore keeps the target's marker. `npm run backup:drill` checks all of this.

**Data never flows from production to development or staging.** Rules:
1. No production backup is restored anywhere but (a) production itself, (b) the throwaway containers of `restore-drill.yml`, destroyed with the run, and (c) a production-account scratch database for an incident, deleted afterwards. Never onto a laptop or into staging.
2. Developers do not hold production database strings, the production `DATA_ENCRYPTION_KEY` or the backup decryption key. Bugs are reproduced with synthetic data.
3. Staging's data is synthetic; staging never receives production credentials, keys or backups.
4. The development Neon/Atlas project is marked `development` and its credentials are rotated before go-live; it is never renamed into production.

**How migrations are promoted.** One commit, one image digest, three steps (details in [RELEASE.md](RELEASE.md)):
1. A pull request passes CI (migration safety linter, migration drift check, the full suite on PostgreSQL 18, the backup drill).
2. The tagged release image runs the `migrate` one-off in **staging** (`APP_ENV=staging`, owner role from staging's secret store; canary school first with `--only`), then the smoke test.
3. After approval, the same image runs `migrate` in **production** (`APP_ENV=production`), then the API and worker roll. Migrations are expand-only for one release, so the previous image still runs on the new schema (the rollback).

Nobody runs `db:migrate` against staging or production from a laptop; the marker check refuses a mismatched `APP_ENV`, and the credentials are not on laptops anyway.

## Database roles

Two PostgreSQL roles per environment (decision AR-G-9; AUD-041):

| Role | String | Used by | Rights |
|---|---|---|---|
| Owner (`neondb_owner` on Neon, the master user on RDS, `school_owner` in the production compose) | `POSTGRES_ADMIN_URL` (direct, not pooled) | `db:migrate`, `school:create`, `db-roles.js`, `db:environment`, backups, restores: operator jobs | Creates databases, owns every table, runs DDL |
| Runtime (`school_app`) | `DATABASE_URL` (pooled) | API and worker | Rows only: `SELECT/INSERT/UPDATE/DELETE`, sequences; no DDL, no `TRUNCATE`, cannot disable the ledger's triggers or create databases |

Set-up per environment, once (as the owner):
```sh
# POSTGRES_ADMIN_URL = owner, direct; DATABASE_APP_ROLE=school_app; DATABASE_APP_PASSWORD=<random>
node scripts/db-roles.js --create            # the role, and grants on the registry and every school
npm run db:migrate                           # every run re-grants (new tables, new schools)
APP_ENV=<env> npm run db:environment -- --set <env>
# The API and worker get DATABASE_URL=postgres://school_app:<password>@<pooled host>/school_platform
DATABASE_URL=… node scripts/db-roles.js --check   # exit 1 unless the API's role is least-privileged
```
The API's and worker's environment never contains `POSTGRES_ADMIN_URL` (`docker-compose.prod.yml` already gives it only to `migrate` and `backup`). On Neon, create the role with the script, not in the console (console roles can create databases). For local development `.env.example` uses the same split (`school_app` and `postgres`); the development compose stack keeps one role. MongoDB: `npm run mongo:app-role` (OPERATIONS.md › security checklist).

**For the existing Neon development project** (owner action): run `db-roles.js --create` with the owner's direct string as `POSTGRES_ADMIN_URL`, then put `school_app` in `DATABASE_URL` in `.env`, and mark it: `npm run db:environment -- --set development`.

## Moving the data from Singapore to India

Production should start empty in India, so this is needed only if a pilot school's real data is created on the Singapore project before the Indian environment exists (or for a later provider change). The tools are the portable backup and `restore.js --relocate`, rehearsed by `npm run backup:drill` (step 5b) on every CI run.

**Before the window (no downtime):**
1. Create the target (above): RDS PostgreSQL in `ap-south-1`, an Atlas cluster in Mumbai, Redis, the S3 bucket. Create the target platform database (`createdb school_platform`) and the runtime role (`db-roles.js --create` against the target).
2. Install `pg_dump`/`pg_restore` at the **source** server's major version or newer (Neon: 18; `sh scripts/install-postgres-client.sh 18` on Debian/Ubuntu) and the MongoDB Database Tools on the machine that does the move: ideally an EC2 instance in Mumbai with access to both sides (not a laptop).
3. Rehearse: back up the source, restore it with `--relocate` into a scratch database on the target, time it, delete the scratch copy. The time of this rehearsal is the planning number for step 6.
4. Files: with S3 storage, `aws s3 sync` the old bucket to the new one now (repeat in the window for the last changes). With local storage (today), the files are inside the backup.
5. Announce the window to the schools.

**The window:**
6. Stop writes: scale the API and worker to zero (or turn on the maintenance page). Stop scheduled jobs.
7. Final backup of the source, with the source's settings (`APP_ENV` of the source; owner direct string):
   `DATABASE_URL=<source registry> POSTGRES_ADMIN_URL=<source owner, direct> MONGO_URI=<source> npm run backup`
8. Restore onto the target, every school onto the target's servers:
   `APP_ENV=production DATABASE_URL=<target registry> POSTGRES_ADMIN_URL=<target owner> MONGO_URI=<target> STORAGE_DRIVER=s3 node scripts/restore.js backups/<stamp> --relocate --yes`
   It verifies every table's row count and every collection's document count against the backup. (No school has its own servers today; `--relocate` would bring such a school onto the target too and drop its own strings from the registry.)
9. With the target's settings: `npm run db:migrate`, `node scripts/db-roles.js --grant`, `npm run mongo:sync-indexes`, `npm run directory:rebuild`, `APP_ENV=production npm run db:environment -- --set production`, `npm run db:migrate -- --status` (every school `current`).
10. Point the API's and worker's secrets at the target (`DATABASE_URL` as `school_app`, `MONGO_URI`, `REDIS_URL`, `S3_BUCKET`); `DATA_ENCRYPTION_KEY`, `JWT_SECRET` and `PLATFORM_JWT_SECRET` stay the same (encrypted fields and signed tokens depend on them). Start them; run `node scripts/smoke-test.js https://<api> …`; sign in to each school once.
11. Re-open. Keep the source read-only (revoke the runtime role's login) for 14 days as the fallback, then take a last backup of it, delete the project and its credentials, and update the data-location statement in the customer terms.

**Downtime estimate.** Steps 6–10. Measured: the drill backs up and restores 3 small schools (10,109 rows, 24 MongoDB collections, 33 files) in about 4 s each way (`npm run backup:drill`, PostgreSQL 16, 2026-12-05). For real data the dump and restore are roughly linear in size: about 0.3 GB of PostgreSQL per school of 800 students (OPERATIONS estimates) is in the order of 1–3 minutes per school each way over a same-region link, more across Singapore→Mumbai. Plan **1 hour for up to 10 schools** (most of it checks and the smoke test) and use the step 3 rehearsal to size larger moves; a Sunday night window.

**Rollback during the window:** if a check fails before step 11, scale the target API to zero and start the API on the source again (nothing was written to the source after step 6).

## Owner checklist

1. Choose the provider (AWS Mumbai recommended) and create **two** accounts/projects: staging and production (plus a third account, or another provider, for backup copies).
2. Create the resources of the table above in production (and the smaller set in staging); keep the infrastructure as code (Terraform or the provider's own templates) in a separate repository when they are created.
3. Per environment: runtime role (`db-roles.js --create`), migrations, `db:environment -- --set <env>`, the MongoDB app role, secrets in the secret store.
4. Mark the existing Neon project `development`, switch `.env` to the `school_app` role, rotate its owner password and the Atlas user before go-live.
5. Enable the backup and restore-drill workflows (OPERATIONS.md › Backups) and branch protection (RELEASE.md).
6. Record the data-location decision (India, region names) in the customer terms (AUD-035).
