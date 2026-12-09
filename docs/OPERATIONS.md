# Operations

How to run, deploy, observe, back up and restore the backend. Where it runs and the environments: [HOSTING.md](HOSTING.md); releases: [RELEASE.md](RELEASE.md). Decisions behind these choices are in [DECISIONS.md](DECISIONS.md); what to do when something goes wrong is in [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md).

## Contents

- [Environments](#environments)
- [A database per school](#a-database-per-school)
- [Database connections and time limits](#database-connections-and-time-limits)
- [Processes](#processes)
- [Edge: reverse proxy, TLS and timeouts](#edge-reverse-proxy-tls-and-timeouts)
- [Deployment pipeline](#deployment-pipeline)
- [Migrations](#migrations)
- [Onboarding a school](#onboarding-a-school)
- [The admin console: system admins and school lifecycle](#the-admin-console-system-admins-and-school-lifecycle)
- [Moving a school in from its old system](#moving-a-school-in-from-its-old-system)
- [Observability](#observability)
- [Tracing (OpenTelemetry)](#tracing-opentelemetry)
- [Alerts and dashboards](#alerts-and-dashboards)
- [Alert runbooks](#alert-runbooks)
- [Logs and debugging](#logs-and-debugging)
- [Access log (API monitoring)](#access-log-api-monitoring)
- [Log retention and shipping](#log-retention-and-shipping)
- [Uptime checks and status page](#uptime-checks-and-status-page)
- [Backups and restore](#backups-and-restore)
- [Academic-year archiving](#academic-year-archiving)
- [SMS and WhatsApp](#sms-and-whatsapp)
- [Family sign-in: mobile codes and first sign-in slips](#family-sign-in-mobile-codes-and-first-sign-in-slips)
- [Privacy: audit trail, retention and erasure](#privacy-audit-trail-retention-and-erasure)
- [Security checklist](#security-checklist)
- [Design note: why not row-level security](#design-note-why-not-row-level-security)
- [Design note: languages](#design-note-languages-i18n)

---

## Environments

| Environment | How | Databases | Jobs | Notes |
|---|---|---|---|---|
| Dev, zero install | `npm run dev:memory` | Embedded PostgreSQL 18 + in-memory MongoDB | In-process | Seeds a demo school and prints an admin token. Nothing persists |
| Dev, persistent | `npm run dev` with `.env` | Your local PostgreSQL + MongoDB | In-process (no `REDIS_URL`) | |
| Full stack, dev | `docker compose up -d --build` (`docker-compose.yml`) | Containers with fixed passwords, no auth on MongoDB/Redis, plain HTTP, no backups | Separate `worker` container | **Development only**, never real data |
| One server (VM, on-premises, small production) | `docker compose -f docker-compose.prod.yml up -d --build` | Containers on an internal network, authenticated | `worker` container, Redis required | Caddy with automatic TLS in front, scheduled backups, limits, log rotation (see below) |
| Staging | Same image as production, `APP_ENV=staging` | Managed, separate account and instances, synthetic data | Worker container(s) | Never a copy of production data ([HOSTING.md › Environments](HOSTING.md#environments)) |
| Production | Container platform; recommended: ECS Fargate in AWS Mumbai ([HOSTING.md](HOSTING.md)) | Managed PostgreSQL (PITR on), managed MongoDB (backups on), managed Redis | 1+ worker containers | `REDIS_URL` is **required** (the API and worker refuse to start in production without it, even with one instance) |

**Which environment a process and a database belong to (AUD-018).** `APP_ENV` (`development`, `test`, `staging`, `production`; default `production` with `NODE_ENV=production`, else `NODE_ENV`) names the data set; `staging`/`production` need `NODE_ENV=production`. The platform database carries a marker in its comment, `school_environment=<name>`, set once by its owner: `APP_ENV=<name> npm run db:environment -- --set <name>` (`--show` prints it). The API, worker, seeders and data migrations stop when the marker names another environment; staging and production also stop on an unmarked database; `db:migrate` and `restore` refuse a mismatched marker but accept an unmarked or missing database. Staging and production also refuse to start the API or worker as the owner role. Rules, the environments and the promotion of migrations: [HOSTING.md › Environments](HOSTING.md#environments).

**`docker-compose.prod.yml`** (not run on the development machine: no Docker there; CI checks that it parses):
- **Edge:** Caddy (`ops/caddy/Caddyfile`) terminates TLS with automatic certificates for `PUBLIC_HOST`, redirects HTTP, sends HSTS, compresses, limits bodies to 12 MB and routes `/api/*`, `/files/signed/*`, `/health`, `/ready` to the API and everything else to the web app's container (`WEB_IMAGE`, built from School-Frontend). One domain: no CORS, one certificate. `/metrics` is not exposed.
- **Secrets are required**, never defaulted: compose refuses to start without `POSTGRES_PASSWORD`, `MONGO_ROOT_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `PLATFORM_JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `APP_URL`, `WEB_APP_URL`, `ALLOWED_ORIGINS`, `PUBLIC_HOST`, `ACME_EMAIL`, `WEB_IMAGE`. Use URL-safe values (`openssl rand -hex 24`): they are placed inside connection strings. These live in `.env` (read by compose itself) and are handed to each container only where needed: the database owner's password reaches `migrate` and `backup`, never the API or worker. The API's other settings (SMTP, SMS, S3, `METRICS_TOKEN`…) go in `.env.app`.
- **Data services** (PostgreSQL 18, MongoDB 8.0 with authentication, Redis with a password, append-only and `noeviction`) are on an internal network with no published port and no internet route. The API has no published port either; only the proxy reaches it.
- **Every service:** `restart: unless-stopped`, CPU and memory limits, `json-file` logs rotated at 5 × 50 MB, `no-new-privileges`, all Linux capabilities dropped for the application containers.
- **Backups:** the `backup` service (see [Backups](#backups-and-restore)).
- **Migrations:** the `migrate` one-off runs before `api` and `worker` start, on every `up`.

Configuration is environment variables only; see `.env.example`. Production must set at least: `NODE_ENV=production`, `DATABASE_URL`, `MONGO_URI`, `REDIS_URL`, `JWT_SECRET` (32+ random bytes), `PLATFORM_JWT_SECRET` (32+ random bytes, not `JWT_SECRET`), `DATA_ENCRYPTION_KEY` (32 bytes; keep it in the secret manager and a sealed second place, never next to the backups: encrypted fields in a backup are unreadable without it), `APP_URL` and `WEB_APP_URL` (https, not localhost), `ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS` (stated, 0 if nothing is in front), `STORAGE_DRIVER=s3` + `S3_BUCKET`, `EMAIL_DRIVER=smtp` + `SMTP_URL`, `SMS_DRIVER=http` + `SMS_HTTP_URL` (or `off`), payment keys, `METRICS_TOKEN`.

**Start-up checks (AUD-006).** Every process validates the configuration when it loads it: numbers must be whole numbers (`RATE_LIMIT_MAX=3OO` stops the process), choices must be known values (`NODE_ENV`, drivers, `LOG_LEVEL`, `ACCESS_LOG`, `TENANT_SCHEMA_CHECK`), and all problems are listed together. In production the API and the worker also refuse to start without the settings above, with a short JWT secret or a malformed encryption key, with console/memory email or SMS, with URLs on localhost or without https, without `ALLOWED_ORIGINS` or `TRUST_PROXY_HOPS`, or with files on the container's disk. Two explicit exceptions, each logged as a warning at every start: `ALLOW_LOCAL_STORAGE=true` (one server whose `files` volume is backed up) and `ALLOW_DEVELOPMENT_SETTINGS=true` (console drivers, http/localhost URLs, no `ALLOWED_ORIGINS`: the development compose stack only). Scripts (migrations, backups, school creation) are not held to the API's requirements.

**Settings a deployment usually sizes or reviews** (optional unless marked; defaults in brackets). Every setting, with a comment, is in `.env.example`; the README repeats this short list.

| Area | Settings (default) | What they do | More |
|---|---|---|---|
| Jobs and cache | `REDIS_URL` (**required in production**) | Durable jobs and the shared cache; unset in development, where both run in the API process | [Background jobs](#background-jobs-redis-the-outbox-and-what-to-watch) |
| Database connections | `PG_POOL_MAX` (10), `TENANT_MAX_OPEN` (30), `TENANT_POOL_MAX` (3), `PG_CONNECTION_CEILING` (100) | Per process: the platform pool, the schools whose pools stay open, connections per school; start-up warns when 30 × 3 + 10 passes the ceiling | [Connection budget](#connection-budget-and-sizing) |
| Sign-in sessions | `SESSION_IDLE_MINUTES_STAFF` (30), `SESSION_IDLE_MINUTES_FAMILY` (0 = off) | Inactivity sign-out for employee roles, and for students and parents | [Security checklist](#security-checklist) |
| Password hashing | `PASSWORD_HASH_CONCURRENCY` (`UV_THREADPOOL_SIZE` − 1, so 3), `UV_THREADPOOL_SIZE` (4, Node's own) | scrypt hashes at once per process; set `UV_THREADPOOL_SIZE` in the container's environment, not `.env` | [Security checklist](#security-checklist) |
| Admin console | `PLATFORM_JWT_SECRET` (**required in production**: 32+ bytes, not `JWT_SECRET`), `PLATFORM_SESSION_IDLE_MINUTES` (30), `PLATFORM_SESSION_HOURS` (8) | Signs system admins' sessions; idle and absolute session limits | [The admin console](#the-admin-console-system-admins-and-school-lifecycle) |
| Messaging | `SMTP_MAX_CONNECTIONS` (3), `EMAIL_RATE_PER_SECOND` (10), `SMS_RATE_PER_SECOND` (20), `WHATSAPP_RATE_PER_SECOND` (20); 0 = no limit | Pooled SMTP connections, and messages a second handed to the real providers, per process | [Background jobs](#background-jobs-redis-the-outbox-and-what-to-watch) |
| PDF printing | `PDF_MAX_PAGES` (3), `PDF_MAX_WAITING` (30), `PDF_TIMEOUT_MS` (20000) | Documents printed at once per process, documents that may wait (more get 503 "busy"), time per document | [SchoolPdfRendersFailing](#schoolpdfrendersfailing) |
| Access log | `ACCESS_LOG_SYNC` (false) | `true` writes every line before going on (slower); otherwise lines are queued and flushed at exit | [Access log](#access-log-api-monitoring) |
| API documentation | `API_DOCS` (`off` with `NODE_ENV=production`, `on` elsewhere) | Serves `GET /api/v1/openapi.json` and `/api/docs` | [Security checklist](#security-checklist) |

## A database per school

Every school's data is in **its own PostgreSQL database and its own MongoDB database**. No table or collection holds two schools' rows, so a missed filter cannot show one school another's data. A school can be backed up, restored, moved or deleted on its own.

**One connection string per server.** `DATABASE_URL` and `MONGO_URI` point at the **platform registry**: a small database with two tables. `platform_tenants` lists the schools; `platform_account_directory` is the login directory (see below). Each school's database is the same string with the database name swapped for `school_<code>`. For example, `GVS` becomes `school_gvs`.

| | PostgreSQL on Neon | MongoDB Atlas |
|---|---|---|
| `DATABASE_URL` / `MONGO_URI` | The **pooled** string (host has `-pooler`), database `school_platform`: `postgres://app:…@ep-x-pooler.ap-southeast-1.aws.neon.tech/school_platform?sslmode=require` | The official `mongodb+srv://` string with the database before the `?`: `mongodb+srv://app:…@cluster0.abcde.mongodb.net/school_platform?retryWrites=true&w=majority` |
| Creating a school's database | `POSTGRES_ADMIN_URL`: the **direct** (non-pooled) string of a role that may create databases. Roles made in the Neon console can. | Nothing to do. MongoDB creates the database on first write |
| Database user rights | `POSTGRES_ADMIN_URL`'s role owns the databases it creates; the API connects as a separate least-privilege role (below) | The Atlas user needs read/write on `school_*` databases (or on any database) |
| Connections | One pool per school, opened on first use. At most `TENANT_MAX_OPEN` (30) pools per process, `TENANT_POOL_MAX` (3) connections each; the least recently used pool closes first. Neon's pooler absorbs this | One connection pool per process, shared by every school's database |

| Database user rights | The role owns the databases it creates | The Atlas user needs read/write on `school_*` databases (or on any database) |
| Connections | One pool per school, opened on first use. At most `TENANT_MAX_OPEN` (30) pools per process, `TENANT_POOL_MAX` (3) connections each; over the cap the least recently used **idle** pool closes (never one with a running request or job). See [connection budget](#database-connections-and-time-limits) | One connection pool per process, shared by every school's database |
| Limits to check | Your plan's databases-per-branch limit | None in practice |

### Database roles (least privilege)

| Role | Used by | Rights |
|---|---|---|
| Owner (`POSTGRES_ADMIN_URL`, direct connection) | `migrate`, `create-school`, `db-roles`, backups and restores: operator jobs only | Creates databases, owns every table, runs DDL |
| Runtime (`DATABASE_APP_ROLE`, default `school_app`, the user in `DATABASE_URL`) | API and worker | `SELECT`, `INSERT`, `UPDATE`, `DELETE` on tables, `USAGE` on sequences, read of the migration history. Owns nothing, so it cannot alter or drop tables or **disable the ledger's append-only and archive triggers**; no `TRUNCATE`; not a superuser (so no `session_replication_role`); cannot create databases or roles |

Staging and production refuse to start the API or worker when `DATABASE_URL`'s role ends in `_owner` (Neon's owner naming) or is `POSTGRES_ADMIN_URL`'s role. `.env.example` uses the two strings for local development too. Set-up (once; idempotent):
```sh
DATABASE_APP_ROLE=school_app DATABASE_APP_PASSWORD=<random> node scripts/db-roles.js --create   # as POSTGRES_ADMIN_URL
# DATABASE_URL for the API and worker: postgres://school_app:<password>@<host>/school_platform
node scripts/db-roles.js --check    # with the API's DATABASE_URL: exit 1 unless the role is least-privileged
```
Keep `DATABASE_APP_ROLE` set wherever `db:migrate` runs: every migration run grants the role its rights on what exists (new tables, new schools), and default privileges cover tables created later by the owner. `restore.sh` re-grants too (dumps carry no privileges). Keep `POSTGRES_ADMIN_URL` **out of** the API's and worker's environment (`docker-compose.prod.yml` gives it only to `migrate` and `backup`). On Neon, create the role with the script (as the project owner), not in the console: console roles can create databases. The end-to-end suite runs with the API as such a role with `TEST_DB_ROLE=app npm test`. MongoDB: `npm run mongo:app-role` (see the security checklist).

**How a request finds its school:**
1. The signed-in user's token carries their school's id.
2. After authentication, `tenantContext` looks the school up in the registry (cached for 60 s).
3. The request then runs inside that school. Repositories, transactions and MongoDB models all use the school's own databases without any code change (`db`, `tenantModel`).
4. A suspended school gets `403 This school's account is suspended`. Its users cannot sign in.

**Sign-in by email (the login directory).** People sign in with email and password; no school code. `platform_account_directory` has one row per account: `HMAC-SHA256(key, lower-cased trimmed email)`, the school id and the user id. The plain email is never stored on the platform. The key is derived (HKDF) from `DATA_ENCRYPTION_KEY`, so there is nothing extra to configure. Without the key, the digests cannot be matched against a list of addresses.
- **Kept in step** by the users module: an account's creation (every path: staff, teachers, parents, admissions, CSV imports) writes its row inside the creating transaction; an email change moves it; a deactivation removes it. Accounts with another status (e.g. `BLOCKED`) stay listed, so sign-in can answer "This account is disabled".
- **A copy, always rebuildable.** The schools' `users` tables are the truth. A creation that rolls back can leave a harmless row (sign-in finds no account there). A failed write after an email change or deactivation is logged as `Login directory not updated`. Signing in with a school code or `schoolId` re-adds a missing row.
- **`npm run directory:rebuild`** (every active school) or `npm run directory:rebuild -- --code GVS` recomputes the rows from the schools' accounts. It is idempotent and safe while the API runs. Run it after restoring or moving a school, after changing `DATA_ENCRYPTION_KEY`, and when the log line above appears. `school:create`, `school:seed-demo` and `dev:memory` run it for the accounts they write directly.

Refresh tokens and password links carry the school id, so they never need the directory.

**Jobs:** every job runs in the school it was queued for. Daily schedules (late fees, reminders, library sweeps) fan out: one run per active school, each in that school's databases.

**A school on its own servers:** pass `--database-url` and `--mongo-url` to `school:create`. The strings are stored encrypted with `DATA_ENCRYPTION_KEY`, and that school ignores the templates. This is useful for a large school, or one that requires data residency.

**Moving a school:**
1. Dump its two databases (see [Backups](#backups-and-restore)).
2. Restore them on the new servers.
3. Point its registry row at the new strings.

## Database connections and time limits

**A transaction uses one connection.** Inside `transaction(fn)`, `db` is that transaction: a repository or service that `fn` calls without `{ dbc: tx }` joins it instead of taking a second connection from the school's pool, and a `transaction()` inside it is a savepoint. Work that `fn` starts without awaiting it (a timer, an unawaited promise) uses the pool once the transaction has ended. In-process jobs never inherit a request's transaction. Passing `{ dbc: tx }` is still the clearest style.

**Every wait is bounded** (platform pool and every school's pool; milliseconds, `0` turns one off):

| Variable | Default | What happens when it is reached |
|---|---|---|
| `PG_CONNECTION_TIMEOUT_MS` | 5000 | No free pooled connection in time: `503 SERVICE_UNAVAILABLE`, `Retry-After: 2` |
| `PG_STATEMENT_TIMEOUT_MS` | 30000 | One statement runs longer: cancelled, `503`, `Retry-After: 5` |
| `PG_LOCK_TIMEOUT_MS` | 10000 | Waiting for a row someone else is changing: `409 "Someone else is changing this record right now…"` |
| `PG_IDLE_IN_TRANSACTION_TIMEOUT_MS` | 30000 | A transaction left open while the code waits on something else: the server ends the session, the request fails with `503`, the process keeps running |
| `PG_TIMEOUTS_VIA` | `auto` | `connection`: the three server limits are startup parameters of every connection. `transaction`: `SET LOCAL` at the start of every transaction (needed behind a transaction-mode pooler such as Neon's `-pooler` host or PgBouncer, which refuse session settings; single statements outside a transaction then rely on the pooler's own limits). `auto`: `transaction` when the host contains `-pooler` or the URL has `pgbouncer=true`, else `connection` |

**Closing idle schools' pools.** Above `TENANT_MAX_OPEN` open schools per process, the pool of the least recently used school that is idle (no request or job inside it, no connection checked out, nobody waiting) is closed in the background. A busy school's pool is never closed: when every school over the cap is busy, the process stays over the cap until one goes idle. `school_tenant_pool_evictions_total` counts the closings; a high rate means the cap is too low for the number of active schools (each reopening costs new connections).

**A lost connection** (failover, an administrator ending a session, the idle-in-transaction limit) fails the request that was using it with `503`; the pool discards the connection and the process keeps serving every school. **A saturated school** (requests waiting longer than `PG_POOL_SATURATION_MS`, default 2000, for one of its connections) is logged as a warning, listed by `GET /ready` and counted by `school_pg_pools_saturated`.

Raise `PG_STATEMENT_TIMEOUT_MS` / `PG_IDLE_IN_TRANSACTION_TIMEOUT_MS` for a one-off script that runs long statements (data migrations run through the same pools; `npm run db:migrate` does not). The migrator's own connections have no limits.

### Connection budget and sizing

Each API and worker process keeps a pool for every school it has served recently. The most PostgreSQL connections one process can open:

```
per process = TENANT_MAX_OPEN x TENANT_POOL_MAX + PG_POOL_MAX        defaults: 30 x 3 + 10 = 100
all processes = per process x (API processes + worker processes)     3 processes: 300
```

It is logged at start-up (`PostgreSQL connection budget`), as a warning when it is above `PG_CONNECTION_CEILING` (default 100, `0` = no warning). Set the ceiling to this process's share of what the database accepts: the server's `max_connections` minus reserved and other clients, divided by the number of processes (a default PostgreSQL server allows 100 in all). Busy schools are never closed to stay under `TENANT_MAX_OPEN` (see above), so the real peak can pass the budget for a while; `school_tenant_databases_open` above `TENANT_MAX_OPEN` shows it.

Options, cheapest first (none changes the database-per-school design):

The defaults fit the default ceiling (100), so a single process starts without the warning (O1; they were 50 x 5 + 10 = 260). With several processes on one server, lower the ceiling to each process's share and the pools with it.

1. **Smaller pools.** A transaction now uses a single connection, so `TENANT_POOL_MAX=2` or `3` (the default) serves an ordinary school; raise it only for a school that runs heavy reports at the same time as daily work. Set `TENANT_MAX_OPEN` to the number of schools a process serves at the same time, not to the number of schools.
2. **A pooler in transaction mode** (Neon's `-pooler` host, PgBouncer). Clients may open many connections; the server keeps a small pool per database and user. It does not share server connections between schools' databases, so the server-side count still grows with the number of schools active at the same moment, but idle pools cost nothing on the server. `PG_TIMEOUTS_VIA=auto` sets the time limits per transaction there.
3. **Fewer schools per process.** Route requests by school to a group of API processes (a consistent hash on the school id at the load balancer or a thin gateway), so each process holds pools for a subset of schools. Run workers per group as well.
4. **Several database servers (sharding).** A school's registry row can carry its own connection strings (`--database-url` / `--mongo-url` at creation, or a moved school): place new schools on a second server when the first is full. Migrations, backups and the index sync already loop over every registered school.

Before going past a few dozen active schools per database server, load-test the chosen sizes (one request per school across many schools at once, as at morning attendance) and record the measured limits here.

## Processes

One Dockerfile, three image targets (`docker build --target …`; built by CI, see [Deployment pipeline](#deployment-pipeline)):

| Process | Image target | Command | Health check | Scale |
|---|---|---|---|---|
| API | `api` (default) | `node --import ./src/common/observability/tracing.register.js src/server.js` (`npm start`) | `GET /health` | Horizontally; stateless (shared state lives in Redis, which production requires) |
| Worker | `worker` | `node --import ./src/common/observability/tracing.register.js src/worker.js` (`npm run worker`) | the heartbeat file `WORKER_HEARTBEAT_FILE` is less than 60 s old | 1+; BullMQ shares the work. Runs schedules (late fees, fee reminders) |
| One-off | `api` | `node scripts/migrate.js` and `node scripts/sync-mongo-indexes.js` (platform and every school), `node scripts/mongo-app-role.js …`, `node scripts/create-school.js …`, `node scripts/rebuild-directory.js` (login directory) | | Run before rolling out a release |
| Backups | `backup` | `node scripts/backup-scheduler.js` (or `sh scripts/backup.sh` from a scheduler) | age of the last complete backup | One |

The images run as the unprivileged `node` user under `tini`, carry `APP_VERSION` (pass `--build-arg APP_VERSION=<git sha>`; it is on every log line and in the OCI labels), and contain only what runs: no tests, docs, migration snapshots, demo seeders or development scripts (`.dockerignore`). The base image is pinned by version and digest: let Dependabot or Renovate propose updates, and rebuild weekly so Chromium and Debian security fixes are picked up.

**Chromium sandbox:** the API and worker print PDFs with Chromium. Chrome's own sandbox needs user namespaces, which Docker's default seccomp profile blocks, so containers set `PDF_BROWSER_NO_SANDBOX=true` (the compose files do). It is not baked into the image: on a runtime that allows user namespaces (for example Kubernetes with a seccomp profile that permits `unshare`/`clone` of user namespaces), leave it unset and keep the sandbox. Either way the renderer runs with JavaScript off and every network request blocked (`src/common/export/htmlPdf.js`).

Health: `GET /health` (liveness, no dependencies) and `GET /ready` (the platform PostgreSQL database and MongoDB answer; use for load-balancer readiness; it also reports `redis` and the job outbox backlog without failing on them). `/ready` also lists, under `data.schools.saturated`, schools whose requests have waited longer than `PG_POOL_SATURATION_MS` for a database connection; that alone keeps it `200`, because the same school is stalled on every instance and failing readiness would take the other schools down with it. On `SIGTERM` the API drains (AUD-073): `/ready` answers `503` at once, after `SHUTDOWN_READINESS_DELAY_MS` (5 s, for the balancer to notice) it stops accepting connections, lets requests in flight finish, then lets in-process jobs and PDF renders finish and closes the pools; whatever is still running at `SHUTDOWN_TIMEOUT_MS` (25 s) is logged and the process exits with 1. The worker does the same for its running jobs (BullMQ hands a job cut off at the deadline to another worker as stalled). Keep the orchestrator's grace period above the timeout (`stop_grace_period: 30s` in both compose files; `terminationGracePeriodSeconds` on Kubernetes).

### Background jobs: Redis, the outbox and what to watch

- **Redis is required in production.** `src/server.js` and `src/worker.js` refuse to start with `NODE_ENV=production` and no `REDIS_URL` (there is no single-instance exception: every production topology above has Redis; decision AR-A2-1). Without Redis (development, tests) jobs run in the API process and are lost on restart.
- **Job outbox.** A job queued while a request changes a school's data (event subscribers, email/SMS deliveries, a scheduled announcement, an import) is written to that school's `job_outbox` table, inside the request's transaction when there is one, and handed to BullMQ after the commit. If Redis does not take it (down, slow), the request still succeeds, the row stays, and the relay hands it over later: every API and worker process retries its own failed hand-overs every 5 s; the worker sweeps every active school every `OUTBOX_SWEEP_SECONDS` (60) and once at start-up, which also covers a process that stopped between commit and hand-over. Rows back off from 5 s to at most 15 minutes and are never dropped (except a row naming a job the code no longer defines). Jobs queued by job handlers go to the queue directly; the handler is retried if Redis refuses them.
- **Watch:** `school_outbox_rows{state="stuck"}` (rows older than `OUTBOX_STUCK_SECONDS`, 300, that the queue has not taken; alert `SchoolOutboxStuck`), `school_outbox_oldest_pending_seconds`, `school_outbox_relayed_total{outcome="sent|failed|dropped"}`, and the warning "Outbox rows are stuck". To look at them: `SELECT job_name, attempts, last_error, created_at FROM job_outbox WHERE sent_at IS NULL ORDER BY created_at` in the school's database.
- **Schedules (AUD-089).** Daily school work runs at the school's own local time (`tenants.timezone`): late fees and hold expiry 06:00, fee reminders 09:00, library circulation 09:30, settlement import 11:30, missed-register alerts 19:30, low-attendance alerts 20:00. A tick every 15 minutes (`framework.localSchedules.tick`) enqueues each one for the schools whose local time has reached it and that have not had today's run (claimed once per school and local day through Redis, so several workers do not double it; a tick missed while no worker ran is caught up the same day). Sub-daily and housekeeping schedules keep a UTC cron (BullMQ is given `tz: "UTC"`). On start the worker removes from Redis every BullMQ job scheduler the code no longer defines.
- **When Redis is down** nothing hangs (AUD-071): handing a job to BullMQ gives up after `JOBS_ENQUEUE_TIMEOUT_MS` (2 s), and for 5 s after a failure new rows skip the hand-over and wait for the relay, so requests do not each wait for the timeout. Cache commands give up after `REDIS_COMMAND_TIMEOUT_MS` (1 s) and degrade: cached lookups are recomputed, sign-in counters count per process. Revocation markers do not degrade: sign-out, password reset and deactivation answer `503` until Redis is back (AR-A2-4), and authenticated requests check the session's own row in the database instead of the marker (AR-A2-5), so they keep working. `GET /ready` reports `redis: false` but stays `200` (Redis is shared by every instance; taking them all out of the balancer would turn a partial outage into a total one); alert on `school_redis_up` (`SchoolRedisDown`) and `school_cache_errors_total`.
- **Bulk invoice generation (AUD-021).** A generation of more than 200 students (or with `background: true`) is a run in the school's `invoice_generation_runs` table. The job `finance.generateInvoices` processes it: 200 students per transaction, the run's progress committed with each batch. It is retried three times (10 s back-off, doubling), and each attempt resumes after the last committed batch. After the last attempt the run is `FAILED` with the reason in `error`, and the failure is reported like any failed job (`school_jobs_total{job="finance.generateInvoices",outcome="failed"}`). Nothing needs repairing by hand: the office generates again, and installments already invoiced are skipped. A run left `RUNNING` by a worker that died is finished by BullMQ's stalled-job retry. Without Redis (development), it stays `RUNNING` until someone generates again: that is refused with 409 while the run is open, so close it first with `UPDATE invoice_generation_runs SET status = 'FAILED', error = 'abandoned', finished_at = now() WHERE id = '…'` in the school's database. To look at runs: `SELECT status, students_done, students_total, invoices_created, error, created_at FROM invoice_generation_runs ORDER BY created_at DESC LIMIT 20`.
- **Notification deliveries (AUD-080).** A message to many people is queued as one job per channel and batch of 25 people (`communication.deliver`, or `communication.deliverBulk` for announcements and sends to more than 25). Bulk jobs carry a BullMQ priority, so alerts, receipts and sign-in codes queued after an announcement still go first. Each process hands at most `EMAIL_RATE_PER_SECOND` (10), `SMS_RATE_PER_SECOND` (20) and `WHATSAPP_RATE_PER_SECOND` (20) messages a second to the real providers (0: no limit; the provider sees that times the worker processes); SMTP connections are pooled (`SMTP_MAX_CONNECTIONS`, 3 per process).
- **Imports and exports (AUD-084).** An import writes 25 rows per transaction, each row in its own savepoint (a bad row is rolled back alone) and saves its progress after each commit. Spreadsheet exports are streamed to the client a chunk of rows at a time; one export holds at most 50,000 rows (the student roster, fee collections) and a larger one is refused with 422 saying what to narrow.
- **Timetable solves (AUD-007)** run in worker threads of the API process: `TIMETABLE_SOLVER_THREADS` (2) at once, `TIMETABLE_SOLVER_QUEUE` (10) waiting, more refused with 503. A solve still running `TIMETABLE_SOLVER_GRACE_MS` (15 s) after its time limit (at most 60 s) is terminated. Each solve holds one CPU core for its time limit, so size the API's CPU allowance with the threads in mind, or set 1 thread on a one-core instance. One school generates one timetable at a time (a cache key, shared by every instance through Redis). Watch `school_worker_tasks_total{pool="timetable-solver",outcome=completed|failed|timeout|cancelled|refused}` and `school_worker_tasks{pool,state=running|waiting}`. A rising `refused` count means more threads, or more API instances.
- **Testing the BullMQ path:** `test/suites/43-jobs-bullmq.suite.js` and `44` run against `TEST_REDIS_URL`: CI starts a `redis` service container for it; locally, without it, `npm test` starts a throwaway `redis-server` on a free port when one is installed (`REDIS_SERVER`, the PATH or Homebrew's), with no persistence, and skips those suites only when there is none.
- **Testing the production drivers (AUD-026):** the S3 storage driver, the SMTP e-mail and HTTP SMS drivers and the Razorpay refund adapter run their real client code against local stand-ins in `test/helpers/fake-services.js` (suites 64–66); no outside account is needed.

## Edge: reverse proxy, TLS and timeouts

One domain serves both the web app and the API (`/api/*`, `/files/signed/*`): one certificate, no CORS, and local-storage images work (they are `same-origin` resources). Schools are found from the signed-in user, so no per-school subdomains or certificates are needed. Razorpay webhooks use the same host with the school id in the path. There are no WebSocket or server-sent-event endpoints.

Example configurations: `ops/caddy/Caddyfile` (used by `docker-compose.prod.yml`, automatic certificates) and `ops/nginx/school.conf`. Either way:

| Setting | Value | Why |
|---|---|---|
| TLS | 1.2 and 1.3; HTTP redirects to HTTPS | |
| HSTS | `max-age=31536000; includeSubDomains` at the proxy (the API also sends it) | Covers the web app's pages too |
| Request body | 12 MB | API: JSON 1 MB, uploads `MAX_UPLOAD_BYTES` 10 MB plus multipart overhead |
| Proxy → API idle keep-alive | 55 s, **shorter** than the API's | Otherwise the proxy reuses a socket Node is closing: intermittent 502s |
| API keep-alive (`HTTP_KEEP_ALIVE_TIMEOUT_MS`) | 65 s, **longer** than the proxy's or load balancer's idle timeout (AWS ALB 60 s, GCP 600 s: raise it there) | Node's default is 5 s |
| API headers timeout (`HTTP_HEADERS_TIMEOUT_MS`) | 66 s (always kept above the keep-alive) | Node requires it for reused connections |
| API request timeout (`HTTP_REQUEST_TIMEOUT_MS`) | 120 s | Slow uploads and long exports; PDF renders have their own 20 s budget |
| Proxy response timeout | 125 s, a little longer than the API's | The API, not the proxy, decides when a request has taken too long |
| Compression | gzip/zstd at the proxy (and the web app's own nginx for its files) | The API does not compress (AUD-082): compressing in Node would spend the event loop's CPU on every answer, and every supported deployment has a proxy or load balancer in front that does it better. Without one (not supported), list payloads go uncompressed |
| Caching | The API sends `Cache-Control: no-store` on every answer; the web app's content-hashed `/assets/` are cached for a year, `index.html` is revalidated (School-Frontend `nginx/default.conf.template`) | A proxy must not cache API answers |
| Proxy access log | off | It would record signed download tokens; the API's access log redacts them |
| `/metrics` | not routed | Scraped on the private network with `METRICS_TOKEN` |

**`TRUST_PROXY_HOPS`** is the number of proxies between the client and the API that add to `X-Forwarded-For`. The API takes the client address that many hops from the right; per-IP sign-in limits and the access log depend on it.
- One proxy (Caddy or nginx as above): `1`. The proxy must **replace** any client-sent `X-Forwarded-For` (Caddy does by default; the nginx example sets it to `$remote_addr`).
- A cloud load balancer in front of the proxy: `2`, the proxy appends (`$proxy_add_x_forwarded_for`), and only the balancer may reach the proxy.
- Too low: every client looks like the proxy, and one school's sign-in limits lock everyone out. Too high: clients can choose their own address by sending the header.

## Deployment pipeline

### CI (every push to `main`, every pull request, and on demand)

Backend `.github/workflows/ci.yml` (actions pinned by commit SHA, read-only token, Dependabot proposes updates weekly):

| Check | What |
|---|---|
| Static checks | Prettier, ESLint, the migration safety linter, migration drift (a model change without a migration fails), `docs/ENDPOINTS.md` up to date |
| Lint and test (Node 22), (Node 24), (Node 24, API as least-privilege role) | The full end-to-end suite on embedded PostgreSQL 18 and in-memory MongoDB; the third runs the API as the runtime role (`TEST_DB_ROLE=app`) |
| Backup and restore drill | `npm run backup:drill` on PostgreSQL 18 (the production major, from the PostgreSQL apt repository) with the MongoDB Database Tools: backup, wipe, restore, compare, region move, environment guard; timings in the run summary |
| Docker images | Builds the `api`, `worker` and `backup` targets with `APP_VERSION` = the commit, and checks their contents (non-root, migrations present, no tests, docs, demo seeders or snapshots; `pg_dump` 18 and `mongodump` in the backup image) |
| Compose files | Both compose files parse (the production one with dummy values) |
| Dependency audit | `node scripts/audit-check.js --level high`: **blocking** on any high or critical advisory in any dependency, unless `audit-allowlist.json` holds a reviewed, unexpired exception ([RELEASE.md](RELEASE.md#dependency-audit-and-exceptions)) |

Frontend `School-Frontend/.github/workflows/ci.yml`: typecheck, lint (errors fail; existing warnings are reported), production build with a bundle-size report, the tests (`npm test`: Vitest unit and journey tests, the API mocked with MSW), the nginx image with a header and SPA-fallback check, and the same blocking dependency audit. Both use the Node version in `.nvmrc`.

Other workflows (backend): `backup.yml` (nightly backup, below), `restore-drill.yml` (monthly), `repo-protection.yml` (weekly branch-protection check).

None of these workflows has run yet (they run on the first push).

### Branch protection and releases

[RELEASE.md](RELEASE.md): branch protection (`scripts/setup-github-protection.sh`, run by the owner after the first push; `scripts/check-github-protection.sh`), calendar versions and tags, the changelog, the order of migrations and deploys, rollback.

## Migrations

- Two migration sets:
  - `migrations/` holds the school schema, applied to every school's database.
  - `migrations-platform/` holds the registry, applied to the platform database.
- `npm run db:generate` (school tables) or `npm run db:generate:platform` (registry) creates SQL from model changes; commit the file. Hand-written SQL (triggers, backfills): `npx drizzle-kit generate --custom --name <name>`.
- New schools get every migration when they are created.
- The school migrations need the `btree_gist` extension (hostel bed bookings), which Neon supports, and use `pg_trgm` (search indexes, migration 0084, AUD-086). Both are trusted extensions: the database owner creates them. Where `pg_trgm` can't be created, 0084 still succeeds with a WARNING and skips its indexes (the searches then scan); install it as a superuser (`CREATE EXTENSION pg_trgm;` in that school's database) and run the last `DO $$ … $$` block of `migrations/0084_trigram_search.sql` there by hand: its `CREATE INDEX IF NOT EXISTS` statements are safe to repeat.

- **Foreign keys without an index** (AUD-134): in a school's database,

  ```sql
  SELECT c.conrelid::regclass AS table_name, a.attname AS column_name, c.confrelid::regclass AS refers_to
  FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  WHERE c.contype = 'f' AND cardinality(c.conkey) = 1 AND a.attname <> 'tenant_id'
    AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid
      AND (i.indkey[0] = c.conkey[1] OR (i.indkey[1] = c.conkey[1]
        AND i.indkey[0] = (SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'tenant_id'))))
  ORDER BY 1, 2;
  ```

  should list only references to `users` (docs/DECISIONS.md AR-DBC-7).

### Running them: `npm run db:migrate`

The platform database first, then each school (`scripts/migrate.js`, `src/common/tenancy/migrator.js`):

| Safeguard | How |
|---|---|
| One run at a time | A fleet lock on the platform database for the whole run, and a per-database advisory lock inside each database's migration transaction. A second run (another deploy, a school being created) waits up to `MIGRATION_LOCK_WAIT_SECONDS` (60) for the database lock, or stops at once on the fleet lock |
| Bounded locks | Every statement runs with `lock_timeout` = `MIGRATION_LOCK_TIMEOUT` (5 s) and `statement_timeout` = `MIGRATION_STATEMENT_TIMEOUT` (5 min). A migration waiting behind a long transaction fails and rolls back instead of queueing every query on that table for that school. Retry later |
| All or nothing per school | All pending migrations of one database run in one transaction |
| Stop on the first failure | The run stops at the first school that fails and lists the schools it did not reach as `not-run`; exit code 1. `--continue-on-error` tries every school and reports all failures |
| Canary and batches | `--only CODE[,CODE]` migrates chosen schools (a canary first), `--concurrency N` runs schools in parallel |
| Out-of-order migrations | drizzle decides what is pending by comparing with the **newest** applied migration only, so a migration merged later with an older timestamp would be skipped forever. The run fails instead and names it; CI's linter refuses such a journal before merge |
| Edited migrations | A migration whose file changed after it was applied is reported as a warning |
| Owner role, direct connection | Migrations use `POSTGRES_ADMIN_URL` with the database name swapped (a school on its own server: its own string), never the API's pooled runtime URL |

`npm run db:migrate -- --status` lists every database's schema version (`current`, `behind` with the pending migrations, `ahead`, `inconsistent`, `unreachable`) and changes nothing; exit code 1 if any is behind or inconsistent.

**Version gate.** The API refuses a school whose database is behind the code: every request for it gets `503 SERVICE_UNAVAILABLE` "This school's data is being upgraded" (logged as `School database schema is behind the code`, counted in `school_tenant_schemas_behind`, alert `SchoolTenantSchemaBehind`), while every other school is served. A database **ahead** of the code is served (the previous release during a rollout). `TENANT_SCHEMA_CHECK=warn` only logs; `off` skips the check.

### Writing them: expand, then contract

Old and new API instances run side by side during a rolling deploy, and a rollback runs the previous image against the new schema. So **every migration must work with the previous release's code**:

1. **Expand** (release N): add tables, nullable columns or columns with a default, new indexes. The code of release N writes both old and new shapes where needed.
2. **Backfill** in batches outside the schema transaction (a job or a one-off script), never as one huge `UPDATE` in a migration.
3. **Enforce** (release N+1): `ADD CONSTRAINT … NOT VALID`, then `VALIDATE CONSTRAINT` in a later migration; `SET NOT NULL` only after a validated `CHECK (col IS NOT NULL)`.
4. **Contract** (release N+2 or later): drop the old column or table once no running release reads it.
- Never rename in place: add the new name, copy, switch the code, drop the old one later.
- Start every migration that touches existing tables with `SET LOCAL lock_timeout = '5s';`.
- `CREATE INDEX CONCURRENTLY` cannot run inside the migrator's transaction. For a large table, build the index by hand on every school before the release (`CREATE INDEX CONCURRENTLY IF NOT EXISTS …`) and let the migration say `CREATE INDEX IF NOT EXISTS` (a no-op there, a fast build on new, empty schools).
- Rolling back = deploying the previous image; there are no down migrations. Take a backup (or a provider snapshot) before every migration run.

**CI enforces this** with `node scripts/lint-migrations.js` for every migration not in `scripts/lint-migrations.baseline.json` (the 56 + 2 migrations written before the rule, kept as they are and protected from edits by checksum). It refuses `DROP TABLE`, `DROP COLUMN`, `ALTER COLUMN … TYPE`, renames, `ADD COLUMN … NOT NULL` without a default, `SET NOT NULL`, validating `FOREIGN KEY`/`CHECK` constraints, non-concurrent `CREATE INDEX`, `DISABLE TRIGGER` and a missing `lock_timeout` on existing tables (tables created in the same file are exempt), plus out-of-order or missing journal entries. A deliberate exception is written in the migration with its reason, where review sees it: `-- migration-lint: allow drop-column -- contract step of 0061, unused since release 2026.12`.

Database rules that must hold for every write path live in migrations as triggers. Example: archived academic years are read-only. A trigger raises SQLSTATE `ZA4xx`, and the API turns it into an HTTP 4xx carrying the trigger's message. Only `ZA4xx` messages ever reach users.

## Onboarding a school

Schools are created by an operator (self-service sign-up is not built). The script creates the school's PostgreSQL database, runs all migrations on it, registers the school, builds all of its MongoDB indexes (production builds none automatically), and creates its first admin:

```sh
npm run school:create -- --name "Green Valley School" --code GVS \
  --admin-email principal@gvs.example --admin-first Asha --admin-last Rao --timezone Asia/Kolkata
# its own servers: add --database-url "postgres://…" --mongo-url "mongodb+srv://…"
# docker compose run --rm api node scripts/create-school.js …   (same flags)
```

Before it creates anything it checks that the target databases are not the platform's or another school's, and that they are empty. An existing database that already holds data is refused unless you pass `--adopt` (a database holding another school is always refused). If a run stops after the school was registered (for example the email could not be sent), run the same command again with `--resume`: it finishes the remaining steps, creates the admin if needed and sends a new invitation (the earlier link stops working). A run that stopped before registering is simply run again.

It emails the admin, and prints, a 7-day set-password link: `WEB_APP_URL/set-password?school=CODE#token=…` (the token is in the fragment, which browsers never send to a server or proxy log). The web app posts the token to `POST /api/v1/auth/password-resets`. The admin then signs in with their email and password (the script lists the admin in the login directory), and invites everyone else (`POST /api/v1/auth/invitations`).

## The admin console: system admins and school lifecycle

Schools can also be onboarded, suspended, exported, deleted and re-coded by system admins in the admin console (`/adminConsole`) or with the `school:*` scripts; see [ONBOARDING.md](ONBOARDING.md). Operator notes:

- **After deploying:** `npm run db:migrate` (platform migrations 0002-0007: 0002-0005 the console, 0006-0007 messaging usage and the phone directory) before restarting; then `npm run platform:admin -- --email … --name …` for the first system admin, who sets up an authenticator app at the first sign-in.
- **Lockout.** Five failed passwords from one IP lock that IP out; `PLATFORM_ACCOUNT_MAX_FAILED_LOGINS` (10) from anywhere lock the admin for `AUTH_LOCKOUT_MINUTES`, except from IPs the admin signed in from in the last 30 days. Someone who knows the email can still keep the admin out of a new address; if that matters, restrict `/api/v1/platform` (and `/adminConsole`) to an office network or VPN at the proxy. Lockouts are in the platform audit trail (`auth.locked`).
- **Session (AUD-165, AUD-166):** signed with `PLATFORM_JWT_SECRET` (required in production, 32+ bytes, different from `JWT_SECRET`; elsewhere a key derived from `JWT_SECRET` is used). The cookie ends after `PLATFORM_SESSION_IDLE_MINUTES` (30) without a request and at most `PLATFORM_SESSION_HOURS` (8) after sign-in; it is renewed (a new token, same session) at most once a minute while in use. It is `Secure` whenever `APP_URL` is https or `APP_ENV` is staging or production. Changing `PLATFORM_JWT_SECRET` signs every system admin out.
- **Lost authenticator app:** the admin signs in with a recovery code; failing that, another operator runs `npm run platform:admin -- --email … --reset-2fa`.
- **Disabled admins (AUD-167):** `npm run platform:admin -- --email … --disable` switches one off. Re-running the command for that email refuses; `--enable` switches them back on with a new password (audited as `system-admin.enable`).
- **Exports** are written to the file storage under `platform-exports/<id>.tar.gz` (S3: with the bucket's server-side encryption, `S3_SSE`), downloaded only through signed links of `PLATFORM_EXPORT_LINK_MINUTES` (10), and removed daily after `PLATFORM_EXPORT_RETENTION_DAYS` (7). A large school's export is built in the worker's temporary directory first: give the worker disk for one school's files plus its tables.
- **Deletion** is due `PLATFORM_DELETION_GRACE_DAYS` (14) after it is confirmed; the hourly job `platform.schools.deleteDue` (worker) carries it out, or `npm run school:delete -- --run-due`. On the shared server the school's database is dropped with `DROP DATABASE … WITH (FORCE)` (PostgreSQL 13 or later), so the role in `POSTGRES_ADMIN_URL` must be able to drop it. A school on its own database server (`--database-url`) keeps the database: its `public` and `drizzle` schemas are emptied, and the database itself is the owner's to remove. MongoDB databases are dropped either way. Backups still hold the school until they age out (`BACKUP_KEEP_DAYS` and the off-site lifecycle rule).
- **Suspended schools' jobs** are re-queued every 6 hours and dropped after 60 days (`jobs_total{outcome="paused"|"dropped"}`).

## Moving a school in from its old system

A school that already runs (AUD-031) brings its records in through Administration › Imports (`/administration/imports`, [API](API.md#imports-moving-a-school-in)); there is no operator script. Every kind has a template whose example row imports as it is, a dry run that checks every row and saves nothing, and a commit that skips rows already in the school, so a file can be fixed and uploaded again. Suggested order for the school's admin:

1. **Set up the year:** academic years, classes, sections (and subjects). Students are enrolled into sections of the chosen year.
2. **Teachers and staff** (`staff`, ADMIN): accounts are created with no invitations; send them from the finished import (`POST …/:importId/invitations`) when the school is ready to go live.
3. **Students** (`students`): tick "Keep the admission numbers from the old system" (`keepAdmissionNumbers=true`); the school's rule then becomes one series after the highest kept number (check it on Academics › Roll numbers). Parents are found by email, else by the last 10 digits of the phone; roll numbers come from the file or the next free one.
4. **Opening fee balances** (`fee-balances`, ADMIN, ACCOUNTANT): one previous-dues invoice per student in the chosen year, posted Dr receivables / Cr 3000 opening balance equity on the date of the balances (`asOfDate`). Run it once per year; a different amount for the same student is refused until the old one is cancelled.
5. **Past payments** (`past-payments`, optional): kept for reference on the statement and the family's fee page; never in the balance or the ledger.
6. **Library books and copies** (`library-books`): the old accession number becomes the copy's barcode; one catalogue entry per ISBN (else title and first author).
7. **Stock** (`inventory-stock`): items with their opening quantity and value as one dated receipt (`OPENING-STOCK`).

Check each import's summary (counts, totals, the admission series) and its rows with problems before moving on. These need migrations 0075 (admission-number series, teacher department and designation), 0076 (invoice kinds: ad hoc charges, opening balances, carried dues), 0077 (past payments) and 0078 (transport and hostel billing) applied (`npm run db:migrate`).

**Year end (AUD-032):** after the new year's invoices are set up, finance carries unpaid balances forward (Finance › Invoices › "Carry dues forward", dry run first): one previous-dues invoice per student in the new year, linked to the old invoices, which become `CARRIED_FORWARD`. It can be done before or after archiving the old year: archived invoices stay payable, and only the target year must be open. Cancelling a previous-dues invoice undoes the carry for that student.

## Observability

- **Logs:** two streams. The **application log** (pino JSON on stdout) records what the code did and why something failed, with `requestId` (also in the `X-Request-Id` header and every error response), `tenantId` and `userId`. The **access log** has one line for every request, with its latency, status, bytes and database time, for monitoring the API (see [Access log](#access-log-api-monitoring)). Ship both to your log platform; neither logs request bodies.
- **Metrics:** `GET /metrics` in Prometheus format. It is off unless `METRICS_TOKEN` is set, and requires `Authorization: Bearer <METRICS_TOKEN>`. Series:
  - `school_http_requests_total{method,route,status}` and `school_http_request_duration_seconds` (route = template such as `/api/v1/academics/sections/:sectionId`, never raw ids)
  - `school_jobs_total{job,outcome=completed|retried|failed}` and `school_job_duration_seconds`
  - `school_unexpected_errors_total{source=http|job}`
  - `school_pg_pool_connections{state}` (all pools in the process), `school_tenant_databases_open`, `school_pg_pools_saturated` (schools waiting longer than `PG_POOL_SATURATION_MS` for a connection), memory, uptime, `school_event_loop_delay_p99_seconds`
  - `school_jobs_queue{state=waiting|delayed|active|failed}` (refreshed every 15 s), `school_outbox_rows{state}`, `school_outbox_oldest_pending_seconds`, `school_outbox_relayed_total`, `school_redis_up`, `school_cache_errors_total`, `school_rate_limit_store_errors_total`
  - `school_ready` (1/0): what `GET /ready` would answer, evaluated at every scrape (the API runs its readiness checks, the worker its own), so readiness alerts work even where no balancer calls `/ready`
  - `school_pg_pool_waiting_by_school{school}` and `school_pg_pool_longest_wait_seconds{school}` (the school's code; only schools with requests waiting for a connection have a series), `school_tenant_pool_evictions_total`
  - `school_worker_tasks_total{pool,outcome}` and `school_worker_tasks{pool,state}` (the timetable solver's threads)
  - `school_messages_total{channel=sms|whatsapp|email,outcome=sent|skipped|rejected|failed}` (every message handed to a provider) and `school_messaging_limit_reached_total{channel}` (refused by a school's monthly limit)
  - `school_pdf_renders_total{outcome=completed|timeout|unavailable|busy|failed}` and `school_pdf_render_duration_seconds` (certificates and report cards; `busy`: refused because `PDF_MAX_WAITING` documents already waited), `school_report_card_pdf_cache_total{outcome=hit|miss}` (published report cards served from the file storage or printed)
  - `school_audit_write_failures_total{source=request|system}`: audit-trail entries that could not be written (each also logged as "Audit entry not written" with the route and permission); anything above 0 is a hole in the activity log
  - Every job's `school_jobs_total` series and `school_unexpected_errors_total{source}` exist from start-up at 0, so the first failure after a restart is an increase an alert can see (AUD-074). The event-loop p99 is measured since the previous scrape.
- **Worker metrics:** the worker has no API, so it serves `GET /metrics` (same token), `/health` and `/ready` (its Redis answers, not shutting down) on `WORKER_METRICS_PORT` (9464 in `docker-compose.prod.yml`, internal network only; 0/unset = off). Scrape it as job `school-worker`: `ops/prometheus/prometheus.yml` is an example scrape configuration.
- **Alerts and dashboards:** `ops/prometheus/alerts.yml` (32 rules, each with a severity and a runbook below) and `ops/grafana/school-overview.json`; see [Alerts and dashboards](#alerts-and-dashboards). Tests check that every metric a rule or panel names exists and that every rule has a runbook.
- **Tracing:** off by default; OpenTelemetry over OTLP when `OTEL_ENABLED=true`, see [Tracing](#tracing-opentelemetry). With it on, every application- and access-log line written inside a request or job carries `trace_id` and `span_id`.
- **Error tracking:** every unexpected error goes through one function, `reportError`. That covers HTTP 500s and jobs that fail their last attempt. Each is logged and counted. To also send them to Sentry, set `SENTRY_DSN` and build the image with `--build-arg EXTRA_NPM_PACKAGES=@sentry/node@11` (locally: `npm install --no-save @sentry/node`). It is not a dependency: it is loaded only when `SENTRY_DSN` is set, and it brings its own OpenTelemetry setup, which is skipped when `OTEL_ENABLED=true` (AUD-153). Personal data is not sent (`sendDefaultPii: false`, no request bodies, query values removed).

Note: metrics are kept per process. Prometheus scrapes each API and worker instance; aggregate with `sum by (…)`.

## Tracing (OpenTelemetry)

Off by default: with `OTEL_ENABLED` unset or `false` nothing from OpenTelemetry is loaded and nothing leaves the process (a test checks it). On, the API and the worker send traces over OTLP/HTTP (JSON, port 4318) to a collector (decision AR-CQO-1).

**What is traced:** every API request (the span is named after the route template, `POST /api/v1/communication/announcements/:announcementId/publication`), the Express handler, every PostgreSQL and MongoDB statement and Redis command made inside a request or job, outgoing HTTP calls (SMS, WhatsApp, S3, the payment gateway) made inside one, and every job attempt (`job <name>`, a consumer span). A job queued during a request continues the request's trace: the trace context travels in the job's data (`data._trace`, a W3C `traceparent`), through the school's outbox and BullMQ alike, so a request and the e-mails, SMS and fee work it caused show as one trace across the API and the worker. Probes and scrapes (`/health`, `/ready`, `/metrics`) are not traced; background polling and pool housekeeping outside a request or job make no spans.

**Span attributes:** `service.name` (`school-api` or `school-worker`; `OTEL_SERVICE_NAME` overrides), `service.version` (`APP_VERSION`), `deployment.environment.name` (`APP_ENV`), `http.route`, `request.id` (the `X-Request-Id`), `school.id` (the tenant id; on database spans too), `user.role`, `job.name`, `job.attempt`. **No personal data:** URLs lose their query strings and signed-download tokens, request spans lose the caller's IP address and user agent (the access log keeps them), SQL carries placeholders, never values, MongoDB statements have every value replaced by `?`, headers and bodies are not recorded, and exception messages lose the `params: …` part database errors carry.

**Logs:** with tracing on, `trace_id`, `span_id` and `trace_flags` are on every application-log line written inside a request or job, and on every access-log line. In Grafana, link Loki to Tempo with a derived field on `trace_id`, so you can open the trace from a log line.

**Turning it on**

1. Run a collector, or use a hosted one:
   - **Grafana Cloud** (free tier): Stack › OpenTelemetry › Configure gives the OTLP endpoint (`https://otlp-gateway-<region>.grafana.net/otlp`) and an instance id and token. Set `OTEL_EXPORTER_OTLP_ENDPOINT` to it and `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic <base64 of instanceId:token>`. Choose an India region when your plan offers one (data residency); otherwise note the region in the customer terms.
   - **Self-hosted:** an OpenTelemetry Collector (`otel/opentelemetry-collector-contrib`) on the internal network with an `otlp` receiver (`http: 0.0.0.0:4318`), the `batch` processor and an exporter to Grafana Tempo or Jaeger; set `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318`. Do not publish port 4318.
2. On the API and the worker (in `.env.app` for `docker-compose.prod.yml`): `OTEL_ENABLED=true`, `OTEL_EXPORTER_OTLP_ENDPOINT=…` (and `_HEADERS` when the collector needs credentials). Production refuses `OTEL_ENABLED=true` without an endpoint.
3. Optional: `OTEL_TRACES_SAMPLER_ARG=0.1` keeps 10% of new traces (default 1: all). A caller that sends a sampled `traceparent` is always followed. With hundreds of schools, start at 0.1 to 0.25 and raise it while debugging.
4. Restart. The start-up log says `Tracing enabled (OpenTelemetry, OTLP/HTTP)` with the collector's host. Exporter problems (collector unreachable, 401) are logged as warnings; requests are never slowed by them (spans are sent in the background in batches; a full buffer drops spans).

The processes must start with the preload `--import ./src/common/observability/tracing.register.js`: the images, `npm start`, `npm run dev` and `npm run worker` do. Started without it (for example `node src/server.js`), a process with `OTEL_ENABLED=true` logs a warning and runs untraced, because the instrumentations must hook express, pg, mongodb and ioredis before they load.

| Variable | Default | Meaning |
|---|---|---|
| `OTEL_ENABLED` | `false` | Turn tracing on |
| `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) | | The collector's OTLP/HTTP base URL; required in production when on |
| `OTEL_EXPORTER_OTLP_HEADERS` | | `key=value,…`, e.g. `Authorization=Basic …` for a hosted collector |
| `OTEL_EXPORTER_OTLP_TIMEOUT`, `OTEL_EXPORTER_OTLP_COMPRESSION` | 10 s, none | Read by the exporter (`gzip` saves bandwidth to a hosted collector) |
| `OTEL_SERVICE_NAME` | `school-api` / `school-worker` | Service name on every span |
| `OTEL_TRACES_SAMPLER_ARG` | `1` | Share of new traces kept (0 to 1) |

## Alerts and dashboards

Everything is in the repository, ready to load: `ops/prometheus/prometheus.yml` (scrape configuration), `ops/prometheus/alerts.yml` (rules) and `ops/grafana/school-overview.json` (dashboard).

**Self-hosted (Prometheus + Alertmanager + Grafana, on the internal network):**
1. Prometheus: mount `ops/prometheus/` at `/etc/prometheus/`, put `METRICS_TOKEN` in `/etc/prometheus/metrics-token`, list every API instance (`api:3000`) and worker (`worker:9464`, `WORKER_METRICS_PORT`) under its job, and the backup host's node_exporter with the textfile collector reading `BACKUP_METRICS_FILE`. Check the rules with `promtool check rules ops/prometheus/alerts.yml` (CI has no promtool; the test suite checks the structure and the metric names).
2. Alertmanager: route on the `severity` label. `page` goes to the on-call phone (PagerDuty, Opsgenie, Grafana OnCall, or a phone-call integration) at any hour; `ticket` to a chat channel or e-mail for working hours. Group by `alertname` and `school`; repeat `page` every hour, `ticket` every 12 hours. Each alert carries `runbook_url`: show it in the notification template.
3. Grafana: add the Prometheus data source, then Dashboards › New › Import › upload `ops/grafana/school-overview.json` and choose the data source. For traces add a Tempo or Jaeger data source fed by the collector above.

**Grafana Cloud (no servers to run):** run Grafana Alloy (or the Grafana Agent) next to the API on the internal network with a `prometheus.scrape` for the same targets and token as `prometheus.yml`, writing to the stack's Prometheus remote-write endpoint; upload the rules with `mimirtool rules load ops/prometheus/alerts.yml` (or paste them under Alerting › Alert rules › Data source-managed); import the dashboard; point `OTEL_EXPORTER_OTLP_ENDPOINT` at the stack's OTLP gateway for traces (Tempo) and ship stdout logs to Loki. Choose an India region when available (data residency).

**Dashboard panels:** instances up and ready, requests per second, 5xx share, p50/p95/p99 latency, the slowest routes and the routes with most 5xx, 429s and unexpected errors; PostgreSQL connections, per-school connection waits, open and saturated schools, pool evictions, Redis and cache errors; job attempts by outcome, failed and retried jobs by name, queue depth, outbox rows and age, slowest jobs, invoice generation; timetable solver tasks, messages by channel and outcome, monthly limits reached, PDF renders and their p95; memory, event-loop delay, uptime (restarts) and readiness per process; time since the last backup.

## Alert runbooks

Each rule in `ops/prometheus/alerts.yml` links here. Start every investigation with the dashboard, then the logs (filter on `level >= warn`, the `tenantId`, or the `trace_id` of a slow request when tracing is on). Severity: **page** means act now; **ticket** means the next working day.

#### SchoolApiDown
Prometheus cannot scrape an API instance. Check the container (`docker compose ps`, restarts, `docker compose logs --tail 200 api`): a crash at start-up names the setting it refuses (`Refusing to start…`, `Invalid configuration`). If the process runs, check `METRICS_TOKEN` matches Prometheus's token file and the network between them.

#### SchoolWorkerDown
The worker's probe port does not answer: jobs (notifications, fee runs, schedules) stop and wait in Redis and the outbox. Check the worker container and its log; `WORKER_METRICS_PORT` must be set (9464 in the production compose file). Nothing is lost while it is down; restart it.

#### SchoolApiNotReady
The API runs but its readiness checks fail: the platform PostgreSQL or MongoDB does not answer, so the balancer stops sending it traffic. `curl -s http://api:3000/ready` shows which (`postgres: false` or `mongo: false`). Check the database host, credentials, connection limits (`too many connections`), and the network. If every instance is not ready, the outage is the database's.

#### SchoolWorkerNotReady
The worker cannot reach Redis (or is stuck shutting down). `curl -s http://worker:9464/ready`. Check Redis (`SchoolRedisDown` usually fires too) and `REDIS_URL` / its password.

#### SchoolProcessRestarting
A process restarted more than twice in 30 minutes. Look for `Uncaught exception; exiting` or an out-of-memory kill (`docker inspect` shows `OOMKilled`) before each start. A bad release: roll back to the previous image. Memory: see `SchoolMemoryHigh`.

#### SchoolMemoryHigh
Resident memory above 1.5 GB for 15 minutes, close to the container limit. Large exports, imports and PDF renders use memory for a while; steady growth over hours is a leak: note the release, take a heap snapshot on a staging copy, and restart the instance to recover.

#### SchoolEventLoopBlocked
The event loop stalls (p99 above 200 ms): every request on that instance waits. Usually a large synchronous job in the API process (a big spreadsheet parse or export) or CPU starvation (timetable solves on a small instance). Find the slow routes on the dashboard; lower `TIMETABLE_SOLVER_THREADS` on a one-core instance.

#### SchoolApiErrorRate
More than 2% of requests fail with 5xx. The dashboard's "Routes with most 5xx" names them; the logs have `Unhandled error` lines with the stack, route and tenant. A release: roll back. A database: see the database alerts firing at the same time. One school: look at that school's data or migrations (`SchoolTenantSchemaBehind`).

#### SchoolApiSlow
p95 latency above 1 s for 15 minutes. Check "Slowest routes", `Slow database query` warnings, the database's CPU and the connection-wait panels. With tracing on, open a slow request's trace to see which statement or call takes the time.

#### SchoolRateLimitSpike
More than 5% of requests get 429. The access log's `ip`, `route` and `userId` of the 429 lines show who: a client in a retry loop (fix or block it), a credential-stuffing attempt on sign-in (the limits are doing their job; consider blocking the IP at the proxy), or a whole school behind one IP hitting the per-IP limit (check `TRUST_PROXY_HOPS`; raise `RATE_LIMIT_MAX` if it is real traffic).

#### SchoolProcessErrors
An error outside any request or job: an unhandled promise rejection or a lost database connection. The log line (`Unhandled promise rejection`, `Database connection lost`) carries the stack. One lost connection during a database maintenance is expected; repeated ones are a network or database problem.

#### SchoolDatabasePoolWaiting
Requests of the named school have waited more than 5 s for one of its database connections. In the school's database, `SELECT pid, now() - xact_start AS age, state, left(query, 120) FROM pg_stat_activity WHERE datname = '<school database>' ORDER BY age DESC` shows a long report or a transaction left open (`idle in transaction`). End it with `SELECT pg_terminate_backend(<pid>)` if it is stuck. If the school is simply busy, raise `TENANT_POOL_MAX` within the connection budget (see Database connections).

#### SchoolDatabaseStalled
At least one school's requests have waited longer than `PG_POOL_SATURATION_MS` (`GET /ready` lists them under `schools.saturated`). Same steps as `SchoolDatabasePoolWaiting`; the `Database pool saturated` warning names the school.

#### SchoolPostgresPoolSaturated
Requests on an instance have waited for connections for 5 minutes overall. If many schools wait at once, the instance or the database is undersized: add API instances, or raise the pools within `PG_CONNECTION_CEILING` (use a pooler such as PgBouncer before that).

#### SchoolTenantPoolChurn
The instance closes idle school pools to stay under `TENANT_MAX_OPEN` and reopens them moments later, paying a new connection (TLS and authentication) each time. Raise `TENANT_MAX_OPEN` if the connection budget allows, or spread schools over more instances.

#### SchoolTenantSchemaBehind
A school's database is behind the code's migrations, and its requests answer 503. Run `npm run db:migrate -- --status`, then `npm run db:migrate` (see Migrations). Usually a migration that failed for one school during a release.

#### SchoolRedisDown
Redis is unreachable: jobs wait in the outbox, cache lookups are recomputed, sign-in throttles count per process, and sign-out, password reset and deactivation answer 503 (revocation markers need Redis); other authenticated requests keep working, checked against the session rows in the database. Check the Redis container or service, its memory (`maxmemory`), and `REDIS_URL`. Nothing is lost: the outbox relays the jobs when Redis is back.

#### SchoolJobsFailing
A job failed its last attempt. The log line `Job <name> failed for good` carries the error, tenant and attempt (and `trace_id`). Fix the cause (an outside service, bad data), then re-trigger the work where the job's module allows it (a notification is resent by publishing again; schedules run again on their next tick).

#### SchoolInvoiceGenerationFailed
A bulk invoice generation (`finance.generateInvoices`) failed after its retries; the run is `FAILED` with the reason in `invoice_generation_runs.error`. Fix the cause, then the office generates again: installments already invoiced are skipped (see Background jobs: bulk invoice generation). Tell the school's office.

#### SchoolJobsRetrying
More than 20% of a job's attempts fail and are retried. Usually an outside service (SMTP, SMS provider, payment gateway) is slow or refusing: check `SchoolMessagingFailures` and the `Job <name> failed; will retry` warnings for the error.

#### SchoolJobQueueBacklog
More than 1,000 jobs have waited for 15 minutes. Workers are down, too few, or one job is slow and holding them: compare "Job attempts by outcome" with "Slowest jobs". Add worker replicas; nothing is lost while they catch up.

#### SchoolOutboxStuck
Outbox rows older than `OUTBOX_STUCK_SECONDS` have not reached the queue: Redis refuses them, or no worker sweeps. Check `SchoolRedisDown` and `SchoolWorkerDown`, then the warning `Job queue did not take outbox rows` for the error. To look: `SELECT job_name, attempts, last_error, created_at FROM job_outbox WHERE sent_at IS NULL ORDER BY created_at` in the school's database.

#### SchoolOutboxBacklog
More than 500 rows are waiting to be handed to the queue. Same causes as `SchoolOutboxStuck`, or a burst (a whole-school announcement) that the relay is still working through.

#### SchoolOutboxOldRows
The oldest outbox row has waited more than 30 minutes: some school's notifications or side effects are late. Same steps as `SchoolOutboxStuck`; the `last_error` column says why.

#### SchoolOutboxRowsDropped
Rows named a job the code no longer defines and were dropped (`Outbox row names no defined job; dropped` in the log). A release removed or renamed a job while rows for it were queued: keep the old job name defined for one release when renaming.

#### SchoolTimetableSolverRefusing
Timetable generation was refused (every solver thread busy and the queue full: the user got a 503 "try again in a minute"). Raise `TIMETABLE_SOLVER_THREADS` (one CPU core each) or `TIMETABLE_SOLVER_QUEUE`, or add API instances.

#### SchoolTimetableSolverTimeouts
Solves time out or fail. A school asked for too much at once (many sections, many attempts): the message tells the user to plan fewer sections. Many schools at once: the instance is CPU-starved.

#### SchoolMessagingFailures
More than 10% of a channel's messages fail at the provider. `rejected` means the provider refused for good: DLT template not registered or its text differs, number not on WhatsApp, sender not approved. `failed` means retryable: credentials, balance, provider outage. Check the provider's dashboard and the job warnings; see SMS and WhatsApp.

#### SchoolMessagingLimitReached
A school reached its monthly limit on a channel; its messages on that channel are skipped until next month and its administrators were told in-app. `npm run messaging:usage` shows who; raise the limit with `npm run messaging:limit -- --code <CODE> --channel <SMS|WHATSAPP|EMAIL> --cap <n>` if the school's plan allows it.

#### SchoolPdfRendersFailing
Certificate and report-card PDFs fail. `unavailable`: Chromium is missing or cannot start (`PDF_BROWSER_PATH`, `PDF_BROWSER_NO_SANDBOX` in containers; `PDF browser failed to start` in the log). `timeout`: renders exceed `PDF_TIMEOUT_MS` (a very large document or a CPU-starved instance). `busy`: more requests than the process prints: `PDF_MAX_PAGES` (3) render at once, `PDF_MAX_WAITING` (30) wait, the rest get 503 "busy, try again" with `Retry-After: 30`; on result day add API instances or raise `PDF_MAX_PAGES` where memory allows (a published report card is printed once per version and day, then served from the file storage under `<school>/report-card-pdfs/`). `failed`: see the `Unhandled error` lines of the certificate routes.

#### SchoolBackupStale
No complete backup for more than 26 hours. Check the backup job's log (`docker compose logs backup`), disk space in `BACKUP_DIR`, the upload command, and the failure webhook. Run one by hand (`npm run backup`) and confirm the metric updates.

#### SchoolBackupMissing
Prometheus has no backup metric at all: the backup job never wrote `BACKUP_METRICS_FILE`, or node_exporter's textfile collector does not read it. Set both up (see Backups: schedule, off-site copy and monitoring).

## Logs and debugging

Every process (API and worker) writes its application log as **one JSON object per line to stdout**: no log files to rotate. The platform collects stdout (Docker, ECS/CloudWatch, Cloud Run, Kubernetes + Loki/ELK/Datadog).

| You want | Do |
|---|---|
| Follow the API locally | `docker compose logs -f api` (or `npm run dev`, which prints coloured lines) |
| One user's failing request | Ask for the `requestId` from the error response (also in the `X-Request-Id` header), then search the logs for it |
| Everything a school did | Filter on `tenantId` |
| More detail temporarily | `LOG_LEVEL=debug`, then restart |

**Fields on every line:** `level`, `time` (ISO), `service`, `env`, `version` (`APP_VERSION`), `pid`, `msg`.

**Request lines** (requests that need attention: `warn` for 4xx and slow requests, `error` for 5xx; requests that went fine are only in the [access log](#access-log-api-monitoring). With `ACCESS_LOG=off`, every request gets a line here, `info` when it worked):
- `req.id`, the requestId
- `method`, `route` (the template), `res.statusCode`, `responseTime` (ms)
- `tenantId`, `userId`, `role`
- `req.url`: the path only, without the query string; a signed download's token is `[redacted]` (AUD-040)
- for failures, `error: { code, message }`: exactly what the client saw (for a 500, the error's message without a failed query's values)

**Other lines worth alerting on:**

| Message | Level | Meaning |
|---|---|---|
| `Unhandled error` | error | A 500. Carries the stack (`err`), the route and the tenant. Also sent to error tracking |
| `Job <name> failed; will retry` / `failed for good` | warn / error | Carries the job name, attempt, tenant and duration |
| `Slow database query` | warn | Query slower than `SLOW_QUERY_MS`. Carries the SQL shape only, never parameter values |
| `MongoDB connection error`, `MongoDB disconnected` / `reconnected` | error / warn | Database connectivity |
| `Database connection lost` (with `tenantId` or `database: platform`) | error | The server or network closed a connection (failover, an ended session, the idle-in-transaction limit). Only the request using it fails; the process keeps running |
| `Database pool saturated: requests wait for a connection` | warn | A school's requests waited longer than `PG_POOL_SATURATION_MS` for a connection (at most once a minute per school). Look for a slow report or a stuck transaction in that school |
| `Unhandled promise rejection`, `Uncaught exception; exiting` | error / fatal | A bug outside a request or job. On an uncaught exception the process exits and the orchestrator restarts it |
| `Report snapshot seal mismatch` | error | A published report card was changed outside the application |

**Never logged:** passwords, tokens, cookies, `Authorization` headers, request bodies, query strings (search terms, emails), signed-download tokens, the values of a failed database query (`params: [removed]` in the message and stack, `params` itself and the row in PostgreSQL's `detail`; `src/common/logging/redact.js`). The application log is written asynchronously (pino's default) and flushed when the process exits.

## Access log (API monitoring)

The access log answers "how is the API doing": traffic, latency, error rates, payload sizes and database time per route. It is separate from the application log above, which answers "what happened in the code and why did it fail". Each line is written when the response closes, including when the client gave up (`outcome: "aborted"`).

| `ACCESS_LOG` | Where | Default for |
|---|---|---|
| `file` | `ACCESS_LOG_DIR/access-YYYY-MM-DD.log` (default `./logs`, one file per UTC day). Files older than `ACCESS_LOG_RETENTION_DAYS` (default 180, the CERT-In minimum; production refuses to start with less; `0` keeps all) are deleted at start-up and at each new day | development |
| `stdout` | Next to the application log. Every access line has `"log": "access"`, so the log platform can route it to its own index | production |
| `off` | Not written | tests |

`ACCESS_LOG_IGNORE=/health,/ready` leaves out exact paths (e.g. load-balancer probes). Writes are asynchronous (AUD-156): a line is queued and written in the background, so no request waits for the disk or a slow log pipe, and whatever is queued is written when the process exits (normal exit, a graceful shutdown, or the exit after an uncaught exception). Only a `SIGKILL` (or an out-of-memory kill) can lose the lines still queued, usually none. `ACCESS_LOG_SYNC=true` writes every line before going on, at a cost per request.

**Fields** (one JSON object per line):

| Field | Meaning |
|---|---|
| `log`, `time`, `service`, `env`, `version`, `pid` | `"access"`; when the response closed (ISO); which process and release |
| `requestId` | Same id as the application log and the `X-Request-Id` header: jump from a slow or failed line to its application-log lines |
| `method`, `route`, `path` | `route` is the template (`/api/v1/users/students/:studentId`, null for paths outside the API router); `path` is the real path without the query string. Signed download tokens are replaced by `[redacted]` |
| `queryKeys` | Names of the query parameters the client sent (never their values) |
| `status`, `outcome` | HTTP status; `success`, `redirect`, `client_error`, `server_error` or `aborted` |
| `durationMs`, `ttfbMs`, `slow` | Total time; time until the response headers were sent; `durationMs > SLOW_REQUEST_MS` |
| `requestBytes`, `responseBytes`, `contentType` | Bytes received (`Content-Length`) and bytes actually sent (including streamed exports) |
| `db.postgres`, `db.mongo` | `{ queries, ms }` the request spent in each database. `ms` is summed across parallel queries; for PostgreSQL it includes waiting for a free pool connection |
| `tenantId`, `userId`, `role` | Who made the request (null before sign-in). `actorHidden: true` with `userId`, `role`, `ip` and `userAgent` null: an anonymous helpdesk raise, the raiser's ticket list, or a request on a raiser's own ticket (`/me/helpdesk/tickets…`, `/helpdesk/me/tickets…`), kept untraceable to the raiser (AUD-141); the `X-Helpdesk-Follow-Up` header is never logged; the application log leaves them out too |
| `ip`, `userAgent`, `referer`, `origin`, `httpVersion` | The client. `ip` honours `TRUST_PROXY_HOPS`; `referer` is cut at `?` (pages such as `/set-password?token=…`) |
| `rateLimit` | `{ limit, remaining }` of the rate limit that applied last |
| `errorCode` | The error code the client saw (`VALIDATION_ERROR`, `NOT_FOUND`, …); the message is in the application log under the same `requestId` |

**Never logged:** request or response bodies, query parameter values, cookies, the `Authorization` header, signed download tokens.

**Reading it.** `node scripts/access-report.js` summarises today's file: request rate, 4xx/5xx rates, latency percentiles per route, average database time and response size, and the most frequent error codes.

```bash
node scripts/access-report.js                                  # today's file
node scripts/access-report.js logs --sort p95 --top 15         # every file, slowest routes first
node scripts/access-report.js logs --sort db                   # where the database time goes
node scripts/access-report.js logs --tenant <tenantId> --since 60   # one school, last hour
docker compose logs api | node scripts/access-report.js -      # ACCESS_LOG=stdout
```

With `jq`, ad hoc questions:

```bash
jq -c 'select(.status >= 500)' logs/access-2026-10-20.log                               # every 5xx
jq -c 'select(.slow) | {route, durationMs, db}' logs/access-*.log                       # slow requests and their DB time
jq -r 'select(.outcome == "aborted") | .route' logs/access-*.log | sort | uniq -c       # clients giving up
```

In a log platform (Loki, ELK, Datadog, CloudWatch), filter `log = "access"` and build panels on `route`, `status`, `durationMs` and `db.*.ms`. These numbers complement the Prometheus metrics: metrics are cheap aggregates to alert on, and the access log has the individual requests behind them.

## Log retention and shipping

The access log is the only record of who **read** what (the audit trail records changes), so it is the evidence an incident investigation and a breach notification rest on ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md)).

**Requirements** (confirm the legal details with counsel):
- **CERT-In Directions of 28 April 2022:** logs of all ICT systems kept for a rolling **180 days**, **within India**, and produced to CERT-In on request; system clocks synchronised to NTP servers of NIC or NPL (or traceable to them).
- **DPDP Rules 2025** (in force for most duties from about May 2027): logs and traffic data kept for at least **one year** for detecting and investigating breaches. Plan for 365 days now.

**What to configure:**
| Where logs go | Retention setting |
|---|---|
| `ACCESS_LOG=file` (single server) | `ACCESS_LOG_RETENTION_DAYS` (default 180; 365 recommended). Back the log folder up with the server or ship it |
| `ACCESS_LOG=stdout` (containers, the production default) and the application log | The log platform's retention: at least 180 days, 365 recommended. `docker-compose.prod.yml` rotates container logs locally (5 × 50 MB per container), which is **not** retention: ship them |
| Proxy (Caddy/nginx) | Access logging is off on purpose (it would record signed download tokens); its error log ships with the rest |

**Shipping options**, all with a region in India (check the provider's current regions and that its support staff access is acceptable):
- AWS CloudWatch Logs in `ap-south-1` (Mumbai) or `ap-south-2` (Hyderabad): the `awslogs` Docker logging driver or Fluent Bit; set the log group's retention to 180 or 365 days; export older logs to S3 in the same region with Object Lock if you keep them longer.
- Google Cloud Logging with a log bucket in `asia-south1`/`asia-south2`, or Azure Monitor in Central India, with the retention set on the bucket/workspace.
- Self-hosted Grafana Loki or OpenSearch on a server in India, fed by Vector or Fluent Bit reading the Docker logs; set `retention_period` (Loki) or an ILM policy (OpenSearch), and put the storage on its own disk.
- Not suitable without checking: SaaS log tools whose data stays outside India.

**And:** restrict access to the log store to the people on the incident rota and record who reads it; never ship request bodies (the API never logs them); keep clocks on NTP (`chrony` with `time.nic.in` / `samay1.nic.in` or the cloud provider's time service, which is traceable).

## Uptime checks and status page

Outages must be noticed by the operator before the schools:
- **External uptime checks** from outside the hosting provider (Better Stack, UptimeRobot, Pingdom, Grafana Cloud synthetic monitoring, or a cron on another provider running `scripts/smoke-test.js`), every 1-5 minutes, alerting the on-call person:
  - `https://<host>/healthz` (web app container) and `https://<host>/ready` (API and its databases);
  - every 15 minutes, `node scripts/smoke-test.js https://<host>` with `SMOKE_EMAIL`/`SMOKE_PASSWORD` of a synthetic account in a canary school (sign-in and `/api/v1/me`);
  - TLS certificate expiry (alert 14 days before);
  - the backup heartbeat (`BACKUP_HEARTBEAT_URL`, a dead man's switch: alert when no complete backup arrived for 26 hours).
- **Inside:** the Prometheus rules in `ops/prometheus/alerts.yml` (availability and readiness, 5xx rate, latency, 429 spikes, per-school database waits, Redis, jobs and retries, the outbox, the timetable solver, messaging failures and monthly limits, PDF renders, stale backups; each with a runbook in [Alert runbooks](#alert-runbooks)), routed by Alertmanager to the on-call channel by severity (`page` wakes someone, `ticket` waits for working hours).
- **Status page** on a separate provider and domain (for example `status.<domain>` on Better Stack, Instatus or Atlassian Statuspage, or a static Upptime/cState page on GitHub Pages), so it stays up when the platform is down. Components: web app, API, sign-in, fee payments, notifications (email/SMS). The incident lead posts within 30 minutes of a SEV1/SEV2 and updates at least hourly; scheduled maintenance is announced 48 hours ahead. Schools are told where it is in their onboarding pack.

## Backups and restore

**Layers:**
1. **Managed PostgreSQL point-in-time recovery** (where the provider offers it). Turn it on with 14–35 days of retention. It restores a whole server to a moment, not one school.
2. **Managed MongoDB backups** (Atlas continuous backup / snapshots): audit log, notifications, announcements, file metadata.
3. **The portable backup**, `npm run backup` (`scripts/backup.sh` → `scripts/backup.js`): provider-independent, one school at a time restorable. This is the one the restore drill proves.
4. **Uploaded files on S3:** bucket versioning, replication to another region or account, a lifecycle rule for old versions. With `STORAGE_DRIVER=local` the files are in the portable backup.

### The portable backup

Every run covers the platform registry and **every registered school**: its PostgreSQL database, its MongoDB database and (local storage) its uploaded files.

```
$BACKUP_DIR/20261130T203000Z/          # UTC start time
  MANIFEST.json                        # schools, files, sizes, SHA-256, row counts, schema version, tool versions
  SHA256SUMS                           # also checkable with: shasum -a 256 -c SHA256SUMS
  platform.postgres.dump               # pg_dump custom format
  platform.mongo.archive.gz            # mongodump archive
  schools/<CODE>.postgres.dump
  schools/<CODE>.mongo.archive.gz
  schools/<CODE>.files.tar.gz          # STORAGE_LOCAL_DIR/<school id>/
  files/_other.tar.gz                  # files that belong to no registered school, if any
```

How it protects itself:
- **Fails loudly.** An unreadable registry, a missing or too old tool (`pg_dump` older than the server's major version), or any dump that fails makes the run exit non-zero. The folder is then `<stamp>.incomplete` (or `.partial` if it stopped), and **nothing is pruned**. The old `list | while read` pipeline hid a failing registry read and reported "Backup complete" with no database in it (AUD-005).
- **One failing school does not stop the others**; the run still exits non-zero at the end and names it.
- **Exact verification.** Each PostgreSQL dump is taken inside an exported snapshot, and the row count of every table is recorded from that same snapshot. Every dump is read back with `pg_restore --list` before the run finishes, and the finished folder is verified (checksums, archives) before old backups are pruned. MongoDB has no shared snapshot with the dump: counts are taken before and after, and a restore demands exact counts only when nothing changed in between.
- **A school disappeared?** If a school in the last complete backup is no longer registered, the run fails and prunes nothing. After deleting a school on purpose, run once with `BACKUP_ALLOW_FEWER_SCHOOLS=yes`.
- **Retention:** complete backups older than `BACKUP_KEEP_DAYS` (14) are deleted, but the newest `BACKUP_KEEP_MIN` (7) are always kept. Failed folders are kept as long, for inspection.
- **No passwords on command lines:** `pg_dump` gets the password through its environment, `mongodump`/`mongorestore` through a private config file.
- **Direct connections as the owner role.** Dumps and restores use `POSTGRES_ADMIN_URL` (direct, not the pooled host) with the database name swapped, never the API's pooled `DATABASE_URL`. A school on its own servers uses its own connection strings.
- **One run at a time** (a lock folder in `BACKUP_DIR`).

| Setting | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | `./backups` | Where backups are written |
| `BACKUP_KEEP_DAYS` / `BACKUP_KEEP_MIN` | 14 / 7 | Retention (see above) |
| `BACKUP_MONGO` | `on` | `off` only where MongoDB is protected another way; the manifest and the restore say so |
| `BACKUP_UPLOAD_COMMAND` | | Off-site copy, run with `$BACKUP_PATH` and `$BACKUP_NAME` set; a failure fails the run (nothing pruned). Example with client-side encryption: `rclone copy "$BACKUP_PATH" offsite-crypt:school/"$BACKUP_NAME" && rclone check "$BACKUP_PATH" offsite-crypt:school/"$BACKUP_NAME"` |
| `BACKUP_S3_URI` | | Shortcut when no upload command is set: `aws s3 cp --recursive` to `<uri>/<name>` |
| `BACKUP_HEARTBEAT_URL` / `BACKUP_FAILURE_URL` | | Requested after a complete / failed run (dead man's switch, e.g. Healthchecks.io) |
| `BACKUP_METRICS_FILE` | | Prometheus textfile for node_exporter: `school_backup_last_success_timestamp_seconds` and size, duration, schools |
| `PG_BIN`, `MONGO_TOOLS_BIN` | PATH | Directories of `pg_dump`/`pg_restore` and `mongodump`/`mongorestore` |
| `BACKUP_SCHEDULE_UTC` | `20:30` | Daily start times (UTC, comma-separated) for `scripts/backup-scheduler.js` |
| `BACKUP_RUN_ON_START` | | `yes`: the scheduler also runs one backup as soon as its container starts |
| `BACKUP_MAX_AGE_HOURS` | 26 | `backup-scheduler.js --check` (the container health check) fails when the last complete backup is older |

Tools: `pg_dump`/`pg_restore` at the **server's major version or newer** (PostgreSQL 18 here), `mongodump`/`mongorestore` (MongoDB Database Tools 100.x), `tar`, `gzip`. The `backup` target of the Dockerfile has them all.

Check a backup without restoring it: `sh scripts/backup.sh --verify backups/<stamp>` (checksums, every manifest entry present, every dump readable, every archive complete). `node scripts/list-databases.js` shows what a backup will cover (no credentials).

### Schedule, off-site copy and monitoring

Nothing runs a backup by itself: pick one scheduler (none has been set up on real infrastructure yet; that is an operator task).

| Deployment | How |
|---|---|
| `docker-compose.prod.yml` | The `backup` service (image target `backup`: Node, `pg_dump`/`pg_restore` 18, MongoDB Database Tools) runs `scripts/backup-scheduler.js`: daily at `BACKUP_SCHEDULE_UTC` (default `20:30` = 02:00 IST; comma-separate for several runs a day), into the `backups` volume. Its health check is `backup-scheduler.js --check` (unhealthy when the last complete backup is older than `BACKUP_MAX_AGE_HOURS`, 26) |
| A VM | `30 20 * * * cd /srv/school-backend && sh scripts/backup.sh >> /var/log/school-backup.log 2>&1` (cron runs in UTC unless told otherwise), or a systemd timer with `OnCalendar=*-*-* 20:30:00 UTC` and `Persistent=true` |
| Kubernetes | A `CronJob` (`schedule: "30 20 * * *"`, `timeZone: Etc/UTC`, `concurrencyPolicy: Forbid`) running the `backup` image with `sh scripts/backup.sh` and a persistent volume for `BACKUP_DIR` |
| ECS / Cloud Run | A scheduled task / Cloud Run job with the `backup` image and the same command |
| GitHub Actions (managed databases) | `.github/workflows/backup.yml`, nightly at 20:30 UTC and on demand; see below |

The scheduler needs the same settings as the API (`.env`) plus `POSTGRES_ADMIN_URL`, which the API itself should not have.

**Off-site:** set `BACKUP_UPLOAD_COMMAND` to copy each complete backup to storage in **another account or provider**, encrypted on the client side, ideally with object lock and a lifecycle rule (for example 35 daily, 12 monthly). An `rclone` crypt remote does both encryption and verification (`rclone check`). Keep backups of Indian schools' data in India. The local folder on the same host is not a backup of that host.

**Monitoring:** `BACKUP_HEARTBEAT_URL` (a dead man's switch that alerts when no ping arrives for a day), `BACKUP_FAILURE_URL`, and `BACKUP_METRICS_FILE` for node_exporter's textfile collector, with the alert `SchoolBackupStale` in `ops/prometheus/alerts.yml`.

**Keys:** `DATA_ENCRYPTION_KEY` and `JWT_SECRET` go into the secret manager and a second, sealed place (for example a printed copy in a safe). Never into the backup folder or bucket: a stolen backup must stay unreadable where it holds encrypted fields.

### Scheduled backup on GitHub Actions (ready to enable)

For managed databases (Neon or RDS + Atlas) and S3 file storage, the repository carries the whole off-site backup as two workflows. Both **do nothing** (a green run with a notice naming the missing secrets) until they are configured.

- **`backup.yml`**, nightly at 20:30 UTC (02:00 IST) and on demand: installs `pg_dump` at the server's major version (`POSTGRES_MAJOR`, default 18, from the PostgreSQL apt repository: the runner's own 16 cannot dump an 18 server), the MongoDB Database Tools (pinned, checksum checked) and `age`; runs `node scripts/backup.js` (every school, verified) whose `BACKUP_UPLOAD_COMMAND` is `scripts/backup-offsite.sh upload`: the backup folder is tarred, **encrypted with age on the runner** to the recipients' public keys, uploaded with its SHA-256 to `s3://<bucket>/<prefix>/<stamp>.tar.age`, and the stored size is read back. Then copies older than `BACKUP_RETENTION_DAYS` (35) are deleted, the newest `BACKUP_KEEP_MIN` (7) always kept. Uploaded files are not in it (`STORAGE_DRIVER=s3`: bucket versioning and replication protect them).
- **`restore-drill.yml`**, the 1st of each month and on demand: fetches the newest copy (fails if it is older than `BACKUP_MAX_AGE_HOURS`, 48, or its checksum differs), decrypts it with the drill's key, `backup.js --verify`, restores it with `restore.js --relocate` into **PostgreSQL 18 and MongoDB 8 containers on the runner** (never onto a real server: `--relocate` keeps even schools with their own servers on the throwaway ones), runs `migrate.js` to the current code and `--status`, starts the API and checks `/ready`. The run summary shows the backup's date and size and the restore time: the measured restore part of the RTO at real size.

Set-up (owner):
1. **Keys:** `age-keygen -o backup-owner.key` on an offline machine (keep the private key in the safe with `DATA_ENCRYPTION_KEY`; it can decrypt every backup) and `age-keygen -o backup-drill.key` for the drill. `BACKUP_AGE_RECIPIENTS` = both public keys (`age1…`, space-separated); `BACKUP_AGE_IDENTITY` = the drill's private key. Anyone with the drill key and bucket read access can read the backups: limit both, or skip the drill key and run the drill by hand.
2. **Bucket:** in India, in **another account** than production (or another provider), versioning and object lock (governance or compliance, 35 days), a lifecycle rule (expire after 35 days, or 35 daily + 12 monthly with a second prefix), Block Public Access. Credentials for the backup job: `s3:PutObject`, `s3:ListBucket`, `s3:GetObject` (size read-back), `s3:DeleteObject` (pruning; leave it out and let the lifecycle rule prune if you prefer); for the drill: `s3:ListBucket`, `s3:GetObject`.
3. **Database access:** the owner's **direct** string (`BACKUP_POSTGRES_ADMIN_URL`; a dedicated read-only role works for `pg_dump` if it can read every table) and a MongoDB user with `backup` or read rights. GitHub-hosted runners connect from changing addresses: Neon accepts them unless an IP allow list is on; Atlas needs its access list opened to them (not recommended) or the job on a **self-hosted runner** inside your network (`BACKUP_RUNNER` variable), or the same command as a scheduled task on the platform (ECS scheduled task with the `backup` image).
4. **Secrets** (Settings › Secrets and variables › Actions): `BACKUP_DATABASE_URL`, `BACKUP_POSTGRES_ADMIN_URL`, `BACKUP_MONGO_URI`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_AGE_RECIPIENTS`, `BACKUP_AGE_IDENTITY` (drill); optional `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION` (default `ap-south-1`), `BACKUP_DATA_ENCRYPTION_KEY` (only when a school has its own database servers), `BACKUP_HEARTBEAT_URL`, `BACKUP_FAILURE_URL`. Variables: `BACKUP_S3_PREFIX`, `BACKUP_RETENTION_DAYS`, `BACKUP_KEEP_MIN`, `BACKUP_MAX_AGE_HOURS`, `POSTGRES_MAJOR`, `BACKUP_RUNNER`. Prefer a GitHub **environment** with required reviewers for these secrets once there is a second maintainer.
5. Run both workflows once by hand (Actions › Run workflow) and read the summaries.

Caveats: GitHub may start scheduled runs late under load, and **disables scheduled workflows in a public repository after 60 days without activity**: the heartbeat URL (a dead man's switch) is what tells you a night was missed. The job starts from an empty runner, so the "a school disappeared since the last backup" check (which compares with the previous local backup) does not apply there. `scripts/backup-offsite.sh` also works on any host (`list`, `prune`, `fetch-latest <dir>`).

### Recovery targets (defaults decided in AR-W3O-3; the owner may change them, then put them in the customer terms)

| | Target (default) | How it is met | Status |
|---|---|---|---|
| RPO, PostgreSQL, managed | 15 minutes | Provider point-in-time recovery (Neon history / RDS PITR, 7+ days); the nightly portable backup (24 hours) under it | Provider setting not verified by anyone yet: check it in the console and record the setting here |
| RPO, PostgreSQL, self-hosted (compose) | 24 hours (12 with two runs a day) | The portable backup; for less, add WAL archiving (pgBackRest or WAL-G) to the `postgres` service | Portable backup rehearsed (drill); WAL archiving not set up |
| RPO, MongoDB | 24 hours (Atlas continuous backup: minutes) | The portable backup; Atlas continuous backup on a dedicated tier | `mongodump`/`mongorestore` round trip exercised by the drill (2026-12-05, Database Tools 100.20.1): every collection identical |
| RPO, uploaded files | 0 with S3 versioning + replication; 24 hours with local storage | Bucket versioning, or the portable backup | |
| RTO, one school | 1 hour | `restore.sh <dir> CODE` + `db:migrate` + `directory:rebuild -- --code` | Drill (2026-12-05): a one-school restore takes seconds for a small school; most of the hour is deciding, fetching and checking |
| RTO, whole platform | 4 hours | `restore.sh <dir>` (or `--relocate` onto new servers) then the same steps | Drill (2026-12-05): full restore of 3 small schools 4.0 s, relocation onto new empty servers 4.1 s (10,109 rows, 24 MongoDB collections, 33 files); the monthly `restore-drill.yml` reports the real-size number |

A restore puts every school back to the backup's moment; with managed point-in-time recovery the PostgreSQL side can be later than MongoDB and the files. After a point-in-time restore, compare the latest report-card publications and files with MongoDB and the storage, and say in the incident notes which window may be inconsistent.

### Restore

Stop the API and workers first (a one-school restore drops that school's databases; their open connections are cut).

```sh
npm run restore -- backups/20261130T203000Z            # everything; asks you to type "restore"
npm run restore -- backups/20261130T203000Z GVS SVS    # only these schools, the others are untouched
#   --skip-mongo  --skip-files  --allow-incomplete  --yes (or RESTORE_CONFIRM=yes)
#   --relocate    every school onto THIS environment's servers (drills, region moves)
npm run db:migrate                                     # an older backup needs newer migrations
npm run mongo:sync-indexes
npm run directory:rebuild                              # one school: npm run directory:rebuild -- --code GVS
```

- **Works on an empty server.** The school list comes from the backup's manifest, not the live registry. Order: the registry first, then each school; each database is dropped if it exists and created empty, then restored. A school on its own server keeps its database and has its schemas emptied (create the empty database there first if the server was lost).
- **Checks before touching anything:** the manifest, the checksum of every file it needs, and the tools. A damaged or incomplete backup is refused (`--allow-incomplete` restores what a failed run did capture).
- **Verifies what it restored:** every table's row count against the manifest, every MongoDB collection's document count, every school's file count. Any difference fails that part; the run reports each part and exits non-zero if any failed. It never prints success for a part it did not check.
- **One school:** where the live registry says it lives (it may have moved); a school the registry no longer lists gets its registry row back from the manifest. Its previous files are moved to `STORAGE_LOCAL_DIR/.pre-restore/<time>/`, not deleted.
- **`--relocate`:** every school goes onto the servers of this environment's `POSTGRES_ADMIN_URL` / `MONGO_URI`, also a school whose registry row names its own servers; the restored registry rows lose those strings. Use it for restore drills (nothing real is touched) and for moving to new servers ([HOSTING.md › Moving the data](HOSTING.md#moving-the-data-from-singapore-to-india)).
- **Environments:** a restore refuses a platform database marked for another environment than `APP_ENV`; an in-place full restore keeps the target's marker, a restore onto an empty server leaves it unmarked (mark it with `db:environment`).
- `DATA_ENCRYPTION_KEY` must be the one in use at backup time: encrypted fields and the connection strings of schools on their own servers are unreadable without it. Keep it in the secret manager, **never** next to the backups.

### The restore drill

`npm run backup:drill` (= `node scripts/backup-drill.js --demo`; options `--pg-bin <dir>`, `--mongo-tools-bin <dir>`, `--report <file.json>`, `--keep`) runs the whole round trip on servers it starts itself (its own `initdb` clusters on free ports and in-memory MongoDB servers, never real databases):
1. provisions three schools with the product's own provisioning code (one on its "own" database; one filled with the full demo data set), fingerprints every table (row count plus a checksum of the rows), every MongoDB collection and every file, and marks the registry `development`;
2. `backup.sh`, `--verify`, `shasum -c`; wipes the server; `restore.sh` on the empty server; compares every fingerprint; checks the restored registry is unmarked; `migrate.js`; starts the API (`/ready`, a sign-in);
3. **region move:** restores the same backup with `--relocate` onto a second empty PostgreSQL + MongoDB, compares every fingerprint (the "own database" school lands on the new server), migrates, starts the API there (`/ready`, sign-in to the relocated school) and checks the first servers were not touched;
4. one-school restore leaves the others untouched; a school the registry lost comes back; the failure cases fail (unreadable registry, a database that cannot be dumped, a damaged or missing file, a school gone from the registry);
5. **environment guard:** with the registry marked `production`, the API, `migrate.js` and `restore.sh` running as development refuse (and touch nothing); an in-place full restore keeps the marker.

It exits non-zero on any failed check and prints the timings (the restore time is a lower bound of the RTO). PostgreSQL: `pg_dump` at least the server's major; the drill's server and client come from the same `--pg-bin`, so any major works.

Last run (2026-12-05, this repository, PostgreSQL 16.15 from Homebrew: no PostgreSQL 18 client tools on the development machine; MongoDB Database Tools 100.20.1): **46 of 46 checks passed**, MongoDB included. Data: 10,109 PostgreSQL rows (9,847 in the demo school), 24 MongoDB collections, 33 files. Seed 23.2 s, backup 4.0 s, full restore 4.0 s, relocation onto new servers 4.1 s. CI runs the same drill on PostgreSQL 18 on every push.

On real infrastructure: `restore-drill.yml` monthly (above), and by hand after any change to the backup set-up. Record each result (date, backup, size, restore time) here or in the incident log.

## Academic-year archiving

- **Archive:** `POST /api/v1/academics/academic-years/:id/archival` (ADMIN).
  - Only a year that has ended and is not current can be archived.
  - Archiving makes its academic records read-only: sections, subjects, teachers, enrollments, exams, marks, class tests, attendance, timetable, calendar and homework, and its fee set-up: fee structures, installment plans, students' plans, concession grants, and transport assignments.
  - The read-only rule is enforced by database triggers, so jobs, imports and future modules obey it too.
  - Reads keep working.
- **Restore:** `DELETE …/archival` makes the year editable again, for example to correct a mark.
- **Collecting is not frozen:** the year's existing invoices stay payable (payments, refunds, cancellations, late fees), but no new invoices are issued for it.
- **Certificates:** one about an archived year can still be issued (an alumnus' TC years later); an issued certificate, in any year, is never edited or deleted, only cancelled.

## SMS and WhatsApp

Every SMS, WhatsApp message and notification email leaves through one dispatcher (`src/modules/communication/messaging/services/dispatch.service.js`): it picks the sender in force (the school's own or the platform's), refuses a template that is not registered for that sender, fills the fixed text, counts the message against the school's monthly limit and keeps the provider's message id so delivery reports can find it. Statuses: `PENDING`, `QUEUED` (the provider accepted it), `SENT`, `DELIVERED`, `FAILED` (from the provider's reports), `SKIPPED` (not sent on purpose, with the reason: no consent, no number, template not registered, limit reached, channel off or a development driver), `STANDBY` / `NOT_NEEDED` (later channels of a fallback order). A development driver never reports `SENT`.

### What the owner sets up (once, outside the code)

1. **DLT registration (India, TRAI).** Register the platform as a *principal entity* on one operator's DLT portal (Jio, Airtel, Vi, BSNL…; any one is enough, the registration is shared). You get the **principal entity id** (19 digits) → `SMS_DLT_ENTITY_ID`.
2. **Sender id (header).** Register a 6-letter header for service/transactional messages (e.g. `SCHOOL`, `GVSCHL`) on the same portal → `SMS_SENDER_ID`.
3. **Content templates.** Register every template of the catalogue *exactly* as `GET /api/v1/communication/messaging/templates` (or Communication › Messaging › Templates) shows it, category *Service Implicit* (alerts to existing customers; OTP may be *Service Implicit* or the operator's OTP category), with `{#var#}` for each variable (30 characters at most each: the API cuts longer values). The keys: `OTP`, `ACCOUNT_INVITE` (the admin console's invitation to a school's administrator: the link itself goes by email), `ATTENDANCE_ABSENT`, `ATTENDANCE_ABSENT_SESSION`, `ATTENDANCE_ABSENT_PERIODS`, `ATTENDANCE_LOW`, `FEE_REMINDER`, `PAYMENT_RECEIVED`, `ANNOUNCEMENT`, `MESSAGE`. Each approval gives a **DLT template id** → `SMS_TEMPLATE_<KEY>=<DLT template id>[:<MSG91 template id>]`. A template without an id is never sent: alerts are `SKIPPED` ("not registered") and a staff message or announcement asking for SMS is refused with 422.
4. **SMS provider.** Default driver `msg91` (MSG91's v5 Flow API):
   - Create an account, complete its DLT step (entity id + header), and for each DLT template create an MSG91 template (SMS › Templates) with the same text and DLT template id; its variables are `var1`, `var2`… in the catalogue's order. Put the MSG91 template id after the DLT id: `SMS_TEMPLATE_ABSENT=1107…:65f0…`.
   - `SMS_DRIVER=msg91`, `MSG91_AUTH_KEY=<auth key>`. `MSG91_TEMPLATE_FIELD=flow_id` only for an account on the older flow ids.
   - Delivery reports: in MSG91's webhook settings, point *SMS delivery reports* at `https://<api host>/api/v1/public/messaging/sms/msg91/reports?token=<MSG91_WEBHOOK_TOKEN>` (or send the token as the `X-Webhook-Token` header). MSG91 does not sign reports, so the long random token is the proof; without it reports are refused (401) and messages stay `QUEUED`.
   - Another gateway: `SMS_DRIVER=http` with a small adapter of your own (`SMS_HTTP_URL`, `SMS_API_KEY`; contract in `src/common/messaging/providers/httpSms.js`), reports signed `X-Signature: sha256=<HMAC-SHA256(SMS_WEBHOOK_SECRET, raw body)>` to `/api/v1/public/messaging/sms/http/reports`.
5. **WhatsApp (optional).** WhatsApp Business Cloud API (Meta):
   - A Meta Business account, **business verification**, a WhatsApp Business app with a phone number (not used in the WhatsApp app), and a **permanent system-user access token** with `whatsapp_business_messaging`. → `WHATSAPP_DRIVER=meta`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET` (App settings › Basic; it verifies the status webhooks, required in production).
   - Create and get approved a *Utility* template per message type you want on WhatsApp, with the body shown in the templates list (`{{1}}`, `{{2}}`… in order) → `WHATSAPP_TEMPLATE_<KEY>=<template name>[:<language>]` (language default `en`).
   - Webhook: callback URL `https://<api host>/api/v1/public/messaging/whatsapp/meta`, verify token = `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (any long random string), subscribe to `messages`. Status updates are verified with `X-Hub-Signature-256`.
   - Families receive WhatsApp only after a parent's **opt-in** (the consent *Messages by WhatsApp* given, at admission, by the office on a paper form, or by the parent in the portal); without it the WhatsApp delivery is `SKIPPED` and the next channel of the fallback order goes.
6. **Production guard.** The API refuses to start in production with `SMS_DRIVER=console|memory` or `WHATSAPP_DRIVER=console|memory` (unless `ALLOW_DEVELOPMENT_SETTINGS=true`, the dev stack only), `SMS_DRIVER=msg91` without `MSG91_AUTH_KEY`, `SMS_DRIVER=http` without `SMS_HTTP_URL`, and `WHATSAPP_DRIVER=meta` without `WHATSAPP_APP_SECRET`. `SMS_DRIVER=off` / `WHATSAPP_DRIVER=off` are allowed (deliveries recorded as skipped).

### A school's own sender

A school with its own DLT registration (or its own WhatsApp number) enters it under **Communication › Messaging** (ADMIN): its header and entity id, a short school name for the texts (30 characters; default its name), then each template's DLT id (and MSG91 template id) or WhatsApp template name. With its own sender on, only its own registrations count; with it off, the platform's (`SMS_TEMPLATE_*`, `WHATSAPP_TEMPLATE_*`). Its WhatsApp access token is stored encrypted with `DATA_ENCRYPTION_KEY` and never returned. The same page sets the **fallback order** per message type (e.g. absence alerts: WhatsApp, then SMS, then email): the next channel is tried when one is skipped, refused, or reported failed.

### Usage and monthly limits

- Every message handed to a provider is counted per school, channel and month (the school's time zone) in the platform database (`platform_message_usage`); one the provider refuses is not counted.
- The owner sets limits: `npm run messaging:limit -- --code GVS --channel SMS --cap 5000` (`--cap none` removes it; without `--channel` it shows the school's limits). Past its limit a school sends nothing more on that channel until next month: deliveries are `SKIPPED` with the reason and the school's administrators get one in-app notice that month. Sign-in codes are counted but never stopped.
- `npm run messaging:usage [-- --month 2026-11]`: every school's counts (and limits) for a month. A school's administrators see theirs under Communication › Messaging › Usage (`GET /api/v1/communication/messaging/usage`).
- Delivery receipts (provider id → school, message) are kept `MESSAGE_RECEIPT_RETENTION_DAYS` (90) and pruned nightly (`communication.pruneMessageReceipts`, 02:40).

## Family sign-in: mobile codes and first sign-in slips

- **Mobile number + one-time code** (`POST /api/v1/auth/otp-requests`, then `/otp-sessions`): parents and students whose account has an Indian mobile number. The code is 6 digits, valid `OTP_TTL_SECONDS` (300), stored only as a keyed hash in Redis; `OTP_MAX_ATTEMPTS` (5) wrong codes lock the number for `AUTH_LOCKOUT_MINUTES`, at most `OTP_MAX_SENDS` (5) codes per number per that window, `OTP_RESEND_SECONDS` (30) between two. The SMS is the `OTP` template: register it (above) or nobody receives a code. A number with accounts in several schools (or a parent and a child sharing one) picks the account after the right code. Requests, wrong codes, lockouts and sign-ins are in each school's audit trail (`auth.otp.*`, `auth.login.otp`).
- **Phone numbers in the directory.** The platform's login directory lists family accounts' mobile numbers (HMAC digests, as emails). After deploying this change run `npm run directory:rebuild` once so existing parents and students are listed; it is also safe to repeat later.
- **First sign-in slips** (`POST /api/v1/auth/sign-in-slips`, office staff): for a student or parent without a usable email. The slip carries the school, the username and an 8-character code valid `FIRST_SIGN_IN_SLIP_DAYS` (14); the code is shown once, stored as a digest, and the issue is audit-logged. The person opens `<WEB_APP_URL>/first-sign-in`, sets a password and is signed in; from then on they sign in with the username and password (or their mobile number).
- **A student's own sign-in** can be off per class (Academics › Classes), per student (`studentLogin`: follow the class, allowed, none) or by the parents (consent *The child's own sign-in*; with the privacy setting `studentLoginNeedsConsent` it must be given first). An account that may not sign in gets no code, no slip and no invitation; its live sessions end at the next refresh.

## Privacy: audit trail, retention and erasure

- **Audit trail entries** keep who acted, the permission, the record id, the time, the IP and the **names** of the fields sent; values only where they say nothing personal (ids, statuses and other codes, amounts, dates of events, yes/no). Names, contact details, free text, government ids, categories, incomes and salaries are stored as `[redacted]` (`src/common/audit/redact.js`). Each entry has a `retainUntil` (the school's audit retention, default 730 days) and MongoDB's TTL index removes it after that.
- **Retention schedule:** every night (02:45, `privacy.retentionPurge`, one job per school) each data class loses what is older than its period: signed-out and expired sessions 90 days, used/expired sign-in links 30, read notifications 365, closed helpdesk tickets 3 years (replies, timeline and attachments with them), finished import records 30 days, audit entries past `retainUntil`, and the optional data of students who left 3 years ago (blood group, mother tongue, notes, photographs, behaviour records, leave requests) and their consent records 3 years after leaving (`consentRecords`; a deleted school's go with its databases). Repeat-protection keys go at expiry (`framework.purgeIdempotencyKeys`). A school changes the periods within bounds under `PATCH /api/v1/privacy/settings`; `POST /api/v1/privacy/retention/runs` (ADMIN) runs it at once. Every class of every run writes a `retention_purge_runs` row (count, cutoff, error) and a log line, and counts into `privacy_retention_purged_total{data_class}` / `privacy_retention_failures_total`: alert on the second.
- **Three different things:** *disable sign-in* (`DELETE /api/v1/users/:userId`: the account; data untouched), *left the school* (the student's enrolment marked LEFT: records stay), and *erase* (`POST /api/v1/privacy/erasures`, ADMIN only, typed confirmation): personal data removed or overwritten for good, a minimised encrypted statutory record kept (admission register entry, service record), the erasure recorded in `privacy_erasures` without the erased values. `GET /api/v1/privacy/erasures/preview` lists what would go, what stays and what blocks it (still enrolled, unpaid invoices, books on loan; for staff, an account that can still sign in; for a parent, a child who is not erased). A PARTIAL erasure (a file or MongoDB step failed) is finished by sending the same request again. Backups still hold the person until they age out (`BACKUP_KEEP_DAYS` and the off-site copies' lifecycle rule): say so in the answer to the person.
- **Field encryption (AUD-065):** right after the `db:migrate` that adds the digest columns, run `node scripts/encrypt-sensitive-fields.js --dry-run`, then without it: it encrypts PEN, APAAR id, category and religion of older students (and fills the PEN/APAAR digests that keep them unique), moves parents' incomes into the encrypted column, and encrypts drivers' licence numbers. Until it has run, older ids are compared in plain by the API. Losing `DATA_ENCRYPTION_KEY` now also loses these values.
- **Stored files on S3** are uploaded with server-side encryption: `S3_SSE=AES256` by default on AWS, `aws:kms` with `S3_SSE_KMS_KEY_ID`, `none` (the default with `S3_ENDPOINT`: MinIO/R2 may refuse the header; encrypt the bucket there). A bucket policy that denies unencrypted puts is still recommended.
- **Once after deploying this change:** `node scripts/redact-audit-payloads.js --dry-run`, then without `--dry-run` (every school, or `--school CODE`), then `npm run mongo:sync-indexes` for the TTL index. It rewrites the payload of every older entry the same way and gives it a `retainUntil`; it skips entries already done, so it can be run again.

## Security checklist

- [ ] `JWT_SECRET` is 32+ random bytes, stored in a secret manager. Rotating it signs out every access token; refresh tokens keep working, because they are opaque and checked in the database.
- [ ] `PLATFORM_JWT_SECRET` is 32+ random bytes and not the same as `JWT_SECRET` (the API refuses to start otherwise); it signs only the admin console's sessions.
- [ ] The web app is served over https: its refresh cookie (`school_refresh`, httpOnly, SameSite=Strict, path `/api/v1/auth/refresh`) is `Secure` whenever `APP_URL` is https or `APP_ENV` is staging or production. With the web app on another origin than the API, list it in `ALLOWED_ORIGINS` (cookies are only accepted from those origins). The access token lives in the page's memory only.
- [ ] Inactivity sign-out: `SESSION_IDLE_MINUTES_STAFF` (30) for employee roles, `SESSION_IDLE_MINUTES_FAMILY` (0, off) for students and parents. The web app signs out after that long without a click or key press, and the API refuses to refresh a session unused for longer.
- [ ] Password hashing (scrypt N=2^14, r=8, p=5, 16 MiB each, OWASP's minimum): set `UV_THREADPOOL_SIZE` in the container's environment (not `.env`: it must be set before Node starts), e.g. 8 on a 2-vCPU API with a busy morning sign-in; `PASSWORD_HASH_CONCURRENCY` (default: the pool size less one) caps the hashes running at once, so file and DNS work keep a thread. Older hashes are upgraded at the next sign-in.
- [ ] `WEB_APP_URL` points at the real web app, so invitation and reset links work. Email (SMTP) is configured.
- [ ] `REDIS_URL` is set (required in production). Sign-out and revocation markers, sign-in throttles and every rate-limit counter live in Redis, shared by all instances; each request also checks the account's stored status and role (cached `ACCOUNT_STATE_TTL_SECONDS`, 30 s), so a role or status changed directly in the database reaches live tokens within that time.
- [ ] `ALLOWED_ORIGINS` lists only the real frontends; `TRUST_PROXY_HOPS` matches the load balancer.
- [ ] TLS is terminated at the proxy or load balancer, with HSTS, body and time limits as in [Edge](#edge-reverse-proxy-tls-and-timeouts); `HTTP_KEEP_ALIVE_TIMEOUT_MS` is above the balancer's idle timeout.
- [ ] Databases sit on private networks, with TLS in `DATABASE_URL`/`MONGO_URI` (`sslmode=require`, `tls=true`).
- [ ] The API's database role is the least-privileged runtime role: `node scripts/db-roles.js --check` passes with the API's `DATABASE_URL` (owns nothing, no `TRUNCATE`, cannot create databases or roles, not a superuser).
- [ ] The application's MongoDB user has the `school_app` role, so published report cards are insert-only even for the application. Self-hosted: `npm run mongo:app-role -- --all --user <user> --password …` with `MONGO_ADMIN_URI`. Atlas does not allow creating roles from the driver: run `npm run mongo:app-role -- --all --dry-run` and create the printed custom role in the Atlas UI. Run it again after releases that add collections, and after adding a school.
- [ ] `POSTGRES_ADMIN_URL` (the role that creates databases) is used only by operators, not set on the API and worker.
- [ ] Razorpay webhooks are configured for each school: `payment.captured`, `refund.processed`, `refund.failed`, all pointing at `POST /api/v1/public/payments/razorpay/<schoolId>/webhook`. Settlements are read daily with the school's keys (06:00, the last 7 days); nothing to configure.
- [ ] The S3 bucket is private. Downloads always go through short-lived signed URLs, served as attachments (only PDFs and images without a file name, such as the logo, inline) with `nosniff`. Local-storage links stop working as soon as their school is suspended; S3 links are checked by S3 alone and work until they expire (15 minutes; 60 for the logo).
- [ ] Mock gateway is off (`PAYMENT_PROVIDER` unset or `razorpay` in production). Each school enters its own Razorpay keys and points its webhook at the URL shown in `GET /finance/payment-settings`. `DATA_ENCRYPTION_KEY` is backed up: without it the stored keys cannot be read.
- [ ] `METRICS_TOKEN` is set, and `/metrics` is reachable only from the monitoring network.
- [ ] `API_DOCS` is unset (off) in production, so `GET /api/v1/openapi.json` and `/api/docs` are not served: the document lists every endpoint with its permission and roles (AUD-129). Developers use `docs/openapi.json`; it is also in the source repository, so keep the repository private for this to hide anything.
- [ ] With tracing on: the collector's OTLP port (4318) is not published, `OTEL_EXPORTER_OTLP_HEADERS` (a hosted collector's credentials) is kept as a secret, and the trace store's region and retention are in the customer terms like the logs'.
- [ ] Backups are encrypted at rest (bucket encryption), and a restore drill is done.

---

## Design note: why not row-level security

A database per school was chosen over shared tables with row-level security (D-45):
- **Isolation by construction.** The application code has no way to name another school's rows. A missing `tenant_id` filter cannot leak data.
- **Simpler operations per school:** back up, restore, move or delete one school with standard tools.
- **No per-request transaction pinning.** Row-level security would hold one connection for the whole request.

**Cost:**
- Migrations run once per school. That takes minutes with hundreds of schools; `migrate.js` reports each school.
- The open connection pools are capped and evicted per process (`TENANT_MAX_OPEN`).

The `tenant_id` column and repository filter remain as a second safety net.

## Design note: languages (i18n)

**API messages:**
- Today messages are English. Every error also carries a stable machine-readable `error.code` and field-level `details`.
- **Recommendation:** clients localise by `code` and field, and API messages stay English (they are for developers and support).
- If schools need server-side localised messages (for example in SMS and email templates), there are two layers:
  1. Notification templates already live in one file per module (`communication/shared/templates/messages.js`). Make them per-language, picking each recipient's language from a new `users.preferred_language` column.
  2. For API messages, use `Accept-Language` → `Content-Language`, with a message catalogue keyed by code.

**Data:**
- Names and text are stored as UTF-8, so any script works.
- **Gap:** generated PDFs (report cards, receipts) use the built-in Helvetica font. Names in Devanagari, Tamil, Arabic and other scripts will not render.
- **Fix:** embed Noto Sans and the needed Noto script fonts (about 1–5 MB each) and register them in `common/export`. The fonts depend on which regions you target, so this is flagged in DECISIONS.
