# School-Backend

Multi-tenant school management API: Express 5, **PostgreSQL** (Drizzle ORM) for relational data, **MongoDB** (Mongoose) for document data. Each school has its own PostgreSQL and MongoDB databases, reached from one connection string per server (Neon and MongoDB Atlas work as-is).

Covers academics (attendance, timetable, exams, report cards, certificates, homework, daily diary, behaviour log, substitutions, student leave, NEP holistic progress cards), fees with online payments, communication (announcements, email, SMS, WhatsApp), reports and government exports (UDISE+, APAAR), a student and parent portal, library, transport, hostel, HR and payroll, inventory, a helpdesk, privacy (consents, notices, erasure, retention) and an admin console for the platform's system admins. There are 300+ endpoints, all role-checked and tenant-isolated, verified by an end-to-end suite against real databases.

- [API guide (v1)](docs/API.md): conventions, roles, response and error formats, workflows
- [Endpoints](docs/ENDPOINTS.md): every endpoint with its roles (generated), plus live docs at `/api/docs` (development; off in production unless `API_DOCS=on`) and the [API changelog](docs/API_CHANGELOG.md)
- [Frontend pages](docs/FRONTEND_PAGES.md): the web app's page specs (page ids such as AD-06) and [who reads what about people](docs/ROLE_PERMISSIONS.md)
- [Data model](docs/DATA_MODEL.md): what lives in PostgreSQL and what lives in MongoDB
- [Operations](docs/OPERATIONS.md): deploy, configure, observe, back up and restore; [performance budget](docs/PERFORMANCE.md)
- [Admin console](docs/ONBOARDING.md): system admins, onboarding and the school lifecycle (suspend, export, delete, re-code)
- [Hosting](docs/HOSTING.md): the production architecture for India, the three environments, the region move
- [Release process](docs/RELEASE.md): CI gate, branch protection, versions, changelog, migrations, rollback
- [Incident response](docs/INCIDENT_RESPONSE.md): severities, on-call, containment, evidence, CERT-In and DPDP notification
- [Decisions for review](docs/DECISIONS.md) (open items), the [Decision log](docs/DECISION_LOG.md) (settled, with reasoning) and the [Roadmap](docs/ROADMAP.md)
- [Security policy](SECURITY.md): how to report a vulnerability

## Run

**Quick start, nothing to install** (throwaway PostgreSQL 18 + MongoDB, wiped on exit):

```bash
npm install
npm run dev:memory
```

It seeds a demo school (code `DEMO`) and an admin who can sign in: `POST /api/v1/auth/login {"email":"admin@demo.example","password":"Admin12345"}` (no school code: the school is found from the email; see [API.md](docs/API.md#signing-in-without-a-school-code)). It also prints a 12-hour admin token. Send the access token as `Authorization: Bearer <token>`.

**A full demo school** (same throwaway databases, about 10 seconds to fill): `npm run dev:demo` adds every kind of account, linked the way a real school is, and a term of history. It prints a sign-in sheet and writes every account (role, user ID, profile ID, code, password) to `docs/DEMO_ACCOUNTS.md`, rewritten each run since the IDs change; every account uses the password `Admin12345`.

- **People:** 9 staff (principal, accountant, 2 office staff, and the 5 module managers), 9 teachers, 30 students in Classes 6–8 (sections A and B), and 50 parents. Siblings share parents; one student has a guardian, one a single mother.
- **Academics:** class and deputy class teachers, subject teachers, a clash-free timetable, daily attendance since the year began, and two exams with marks and published report cards. Homework comes with submissions and grades.
- **Fees:** quarterly and annual plans, concessions, paid, partial and overdue invoices, late fees with one waiver, a refund, and ledger expenses.
- **Other modules:** hostel boarders, bus riders, library loans (overdue, returned and renewed) with a hold, inventory with low stock, leave requests, staff attendance and payroll. Also operator roles, announcements and messages.

All dates are relative to today. `npm run school:seed-demo -- [--code DEMO] [--password Demo12345]` builds the same school on the configured databases (`school_<code>`; refused in production). The code is in `scripts/lib/demo-school/`.

**Against real databases:**

```bash
cp .env.example .env     # set DATABASE_URL (runtime role), POSTGRES_ADMIN_URL (owner), MONGO_URI, JWT_SECRET, WEB_APP_URL
createdb school_platform                  # once, as the owner
node scripts/db-roles.js --create         # once: the API's least-privilege role (school_app)
npm run db:migrate       # create/upgrade the platform database and every school's
npm run db:environment -- --set development   # once: mark these databases as development
npm run school:create -- --name "Demo School" --code DEMO \
  --admin-email admin@demo.example --admin-first Demo --admin-last Admin   # creates school_demo
npm run dev              # or: npm start
```

Requires Node 22+, PostgreSQL 13+ (18 in CI and compose) and MongoDB 6+.

**Whole stack in containers** (API, worker, PostgreSQL, MongoDB, Redis):

```bash
cp .env.example .env     # set JWT_SECRET (and DATA_ENCRYPTION_KEY for production)
docker compose up -d --build
docker compose run --rm api node scripts/create-school.js --name "Demo School" --code DEMO \
  --admin-email admin@demo.example --admin-first Demo --admin-last Admin
```

`school:create` prints and emails a set-password invitation for the school's first admin.

| Script | Does |
|---|---|
| `npm test` | End-to-end suite on embedded PostgreSQL 18 + in-memory MongoDB (every suite; minutes) |
| `npm run test:unit` | Unit tests of pure business logic (`test/unit/**/*.test.js`): fees, grading, attendance, permissions, formatting… No databases, a few seconds |
| `npm run test:e2e -- --suite 55-fee-billing` | One end-to-end suite (or several: `--suite 55 --suite 61`, `SUITES=55,61`) after the suites it `requires` (`test/suites/index.js`); without `--suite`, the same as `npm test`. `-- --trace-deps` (a full run) fails when a suite reads another suite's `world` data without requiring it |
| `npm run test:e2e -- --parallel 4` | Every end-to-end suite in 4 processes, each with its own in-memory databases: the suites that share data stay one chain, the self-contained ones run beside it (logs per process in the temp directory) |
| `npm run test:e2e -- --today 2027-04-15` | The suites as if today were that day. Tests never read `.env` and only reach `127.0.0.1`; "today" is kept inside the suites' 2026-27 school year (`test/helpers/test-env.js`, `test/helpers/clock.js`) |
| `npm run test:e2e -- --route-coverage` | A run, then the routes no test got a success from, writes first |
| `npm run load-test` | Seeds a school of 1,500 students on in-memory databases and measures the busiest pages under load against the budget in `docs/PERFORMANCE.md` (`--students`, `--concurrency`, `--seconds`, `--check`) |
| `npm run test:policy-snapshot` | After a deliberate change to who may call a route: rewrites `test/fixtures/policy.snapshot.json` for review (the API matrix and CI fail while it differs from the code) |
| `npm run lint`, `npm run format` | ESLint, Prettier |
| `npm run db:generate -- --name <change>` | Writes a SQL migration from school-table changes (`db:generate:platform` for the registry) |
| `npm run db:migrate` | Applies pending migrations to the platform database and every school |
| `npm run db:studio` | Browse PostgreSQL in Drizzle Studio (set `DATABASE_URL` to a school's database) |
| `npm run mongo:sync-indexes` | Builds MongoDB indexes in every school's database (production) |
| `npm run worker` | Background job worker (BullMQ with `REDIS_URL`; required in production) |
| `npm run school:create -- …` | Creates a school's databases, migrates them, and invites its first admin |
| `npm run dev:demo`, `npm run school:seed-demo -- …` | A demo school full of linked data: in memory, or on the configured databases |
| `npm run backup`, `npm run restore -- <dir> [CODE]` | Portable backups of every school with a manifest; verified restore (see OPERATIONS.md) |
| `npm run backup:drill [-- --pg-bin <dir> --mongo-tools-bin <dir>]` | Backup → wipe → restore round trip, region move (`--relocate`) and environment guard, on throwaway servers it starts itself; prints the timings |
| `npm run db:environment -- --show / --set <env>` | The platform database's environment marker ([HOSTING.md](docs/HOSTING.md#environments)) |
| `node scripts/smoke-test.js <url>` | Post-deploy smoke test (health, readiness, web headers, a synthetic sign-in) |
| `node scripts/lint-migrations.js` | Migration safety linter (CI) |
| `node scripts/db-roles.js --create/--check` | The API's least-privilege PostgreSQL role |
| `npm run docs:endpoints`, `npm run docs:openapi` | Regenerate docs/ENDPOINTS.md and docs/openapi.json (the web app's API types come from it); CI fails when either is stale (suite 97 also checks openapi.json) |
| `npm run check:cycles` | Fails on an import cycle across modules (CI) |
| `npm run platform:admin -- --email … --name …` | Creates a system admin for the admin console (also `--reset-2fa`, `--disable`, `--enable`; [ONBOARDING.md](docs/ONBOARDING.md)) |
| `npm run school:suspend`, `school:export`, `school:delete`, `school:recode` | The school lifecycle from the command line, as in the admin console ([ONBOARDING.md](docs/ONBOARDING.md)) |
| `npm run directory:rebuild [-- --code GVS]` | Rebuilds the sign-in-by-email directory (after a restore, a move or a new `DATA_ENCRYPTION_KEY`) |
| `npm run messaging:usage`, `npm run messaging:limit -- …` | SMS and WhatsApp counts per school and month; a school's monthly limits (OPERATIONS.md › SMS and WhatsApp) |
| `npm run mongo:app-role -- …` | The API's least-privilege MongoDB role |
| `node scripts/encrypt-sensitive-fields.js`, `node scripts/redact-audit-payloads.js` | One-off privacy migrations after deploying them (OPERATIONS.md › Privacy) |

## Configuration

Environment variables only, validated at start-up (a typo such as `RATE_LIMIT_MAX=3OO` stops the process). `.env.example` lists every setting with a comment and its default; [OPERATIONS.md › Environments](docs/OPERATIONS.md#environments) has what production must set and the start-up checks. Always required: `DATABASE_URL`, `MONGO_URI`, `JWT_SECRET`. Production also refuses to start without, among others, `REDIS_URL`, `PLATFORM_JWT_SECRET` (32+ bytes, not `JWT_SECRET`) and `DATA_ENCRYPTION_KEY`.

Settings a deployment usually sizes or reviews (defaults in brackets; the same list is in OPERATIONS.md):

| Area | Settings (default) |
|---|---|
| Jobs and cache | `REDIS_URL`: required in production; unset in development, where jobs and the cache run in the API process |
| Database connections, per process | `PG_POOL_MAX` (10), `TENANT_MAX_OPEN` (30), `TENANT_POOL_MAX` (3), `PG_CONNECTION_CEILING` (100) |
| Sign-in sessions | `SESSION_IDLE_MINUTES_STAFF` (30), `SESSION_IDLE_MINUTES_FAMILY` (0 = off) |
| Password hashing | `PASSWORD_HASH_CONCURRENCY` (`UV_THREADPOOL_SIZE` − 1, so 3); `UV_THREADPOOL_SIZE` goes in the process environment, not `.env` |
| Admin console | `PLATFORM_JWT_SECRET`, `PLATFORM_SESSION_IDLE_MINUTES` (30), `PLATFORM_SESSION_HOURS` (8) |
| Messaging, per process | `SMTP_MAX_CONNECTIONS` (3), `EMAIL_RATE_PER_SECOND` (10), `SMS_RATE_PER_SECOND` (20), `WHATSAPP_RATE_PER_SECOND` (20); 0 = no limit |
| PDF printing, per process | `PDF_MAX_PAGES` (3) at once, `PDF_MAX_WAITING` (30) waiting, then 503 "busy"; `PDF_TIMEOUT_MS` (20000) |
| Access log | `ACCESS_LOG_SYNC` (false: lines are written in the background and flushed at exit) |
| API documentation | `API_DOCS`: `off` with `NODE_ENV=production`, `on` elsewhere (`/api/v1/openapi.json`, `/api/docs`) |

Tests never read `.env` (`test/helpers/test-env.js`).

## Project structure

```
src/
  server.js              API start-up and graceful shutdown
  worker.js              background job worker (BullMQ, needs REDIS_URL)
  app.js                 Express app: logging, metrics, security, /health, /ready, docs, /api/v1, errors
  routes.js              API v1: public webhooks, sign-in, the admin console (/platform), then
                         authenticate + school context + audit, then each module
  bootstrap.js           connects PostgreSQL, MongoDB, cache, jobs, error reporting
  jobs.js                registry of job and event-subscriber files
  database.schema.js     registry of every module's tables (for the ORM)
  apiDocument.js         the OpenAPI document (served in development, written to docs/openapi.json)
  agentTools.js          registry of the modules' agent tools (REST and MCP, common/agent-tools)

  common/                FRAMEWORK ONLY: no school/business logic
    config/              environment
    auth/                roles, authenticate (JWT), authorize + definePermissions, permission catalogue, grants hook
    validation/          zod setup, validate() middleware, shared schema building blocks
    http/                AppError + error factories, response helpers, error handler, security
    database/            postgres/mongo clients, base columns, createRepository, platform tables
    crud/                createCrudService, createCrudController
    audit/               audit-trail middleware + MongoDB model, log filters, each module's /activity route
    handover/            registry of what a module hands over when someone takes over a person's work
    sequences/           per-tenant number sequences (for generated codes)
    jobs/  events/       background jobs (BullMQ or in-process), domain events, once-only claims
    cache/  storage/     cache (Redis or memory), file storage (S3 or local) with signed links
    messaging/  payments/  email/SMS drivers, payment gateway (Razorpay or mock; each school's own keys per call)
    money/  export/  import/  money in paise; CSV/XLSX/PDF exporters, branding; CSV import
    openapi/             OpenAPI 3.1 generated from the route table
    observability/       Prometheus metrics, error reporting
    crypto/              field encryption for sensitive values
    tenancy/             a database per school: registry, pools, provisioning, migrator, schema gate
    logging/             application log, access log, redaction
    agent-tools/         tool registry served as REST and MCP (defineTool)
    workers/             worker-thread pool (timetable solver)
    utils/               display formatting (names, amounts, counts), list/number/date/text helpers

  modules/               every module has index.js (mounts its submodules' routes) and shared/
                         (code only that module needs: constants, validators, services, utils…)
    auth/                sessions (sign-in, refresh), credentials (passwords, invitations), otp
                         (mobile codes), slips (first sign-in slips)
    users/               accounts admissions students parents teachers staff
    academics/           academic-years classes sections subjects subject-codes class-subjects
                         section-subjects teacher-assignments enrollments calendar attendance
                         timetable scheduling (timetable generator) substitutions grading
                         assessment-schemes assessments exams marks result-policies exam-eligibility
                         admit-cards report-cards certificates homework diary behaviour-remarks
                         student-leaves nep-policy holistic-progress
    portal/              /me: profile, learning, fees, homework, diary, behaviour, certificates,
                         leave-requests, helpdesk, privacy (students, parents, teachers)
    administration/      settings, imports, audit-logs, access (permission catalogue, owners, operator roles, handovers)
    finance/             fee-heads installment-plans late-fee-rules fee-structures concessions invoices
                         payments past-payments credits payment-settings settlements settings ledger
    communication/       notifications announcements messaging (SMS/WhatsApp senders, templates,
                         usage) subscribers (event → message)
    reports/             dashboards exports government-exports (UDISE+, APAAR)
    files/               documents
    library/             policy circulation-rules closures books copies loans holds stock-checks reports
    transport/           vehicles routes assignments fee-slabs roster my-transport
    hostel/              hostels rooms allocations resources resource-assignments my-hostel my-wardenship
    hr/                  staff-attendance leaves payroll
    inventory/           categories vendors items stock reports
    helpdesk/            tickets (queries, complaints, grievances) categories faqs reports
    privacy/             consents notices subject-data erasure retention settings
    platform/            the admin console (/platform, system admins only): schools lifecycle
                         system-admins catalogue audit

migrations/              SQL migrations of every school's database (generated, plus triggers for database-enforced rules)
migrations-platform/     SQL migrations of the platform database (registry, login directory, admin console)
scripts/                 migrate, dev-memory, Mongo index sync, create-school and the school:* lifecycle,
                         backup/restore and the drill, docs generators; data-migrations/ (dev/demo data, and fixes of real data such as 0003)
test/                    unit/ (pure logic, no databases); e2e.test.js + suites/ (one per area, listed in suites/index.js) + helpers/harness.js, helpers/fixtures.js
ops/                     Prometheus alert rules and scrape example, Grafana dashboard, Caddy and nginx proxies
Dockerfile, docker-compose.yml (development), docker-compose.prod.yml (one server), .github/ (CI, Dependabot)
```

### Inside a submodule

Every submodule has the same layout:

```
students/
  index.js               public entry: the services and constants other modules may use (never the router)
  routes/                URL → authorize → validate → controller
  controllers/           HTTP in/out only: calls a service, sends a response
  services/              business rules and transactions
  repositories/          database access (built on createRepository)
  validators/            zod schemas for params, query and body
  permissions/           which roles may do what (definePermissions)
  models/                table definitions (Drizzle) or collections (Mongoose); models/index.js re-exports
                         the tables other modules may read or join
```

### Rules

1. **`common/` is framework only.** It never imports from `modules/`. Anything specific to one module lives in that module (its `shared/` folder if several submodules use it).
2. **Every route has the same chain:** `authorize(permission)` → `validate(schema)` → (optional module middleware) → controller. Authentication, auditing, security headers, rate limiting and error handling are applied once, globally.
3. **Controllers** never touch the database and never `try/catch`. They throw `AppError`s (`notFound`, `conflict`, `unprocessable`…), and the central error handler formats every error the same way.
4. **Services** receive the request context (`ctx = { tenantId, userId, role, academicYearId? }`) first.
5. **Repositories** are always tenant-scoped (`createRepository` adds `tenant_id` and `is_active` to every query). Pass `{ dbc: tx }` to join a transaction.
6. **Cross-module imports** go through public entry points only: `modules/<m>/<submodule>/index.js` (services, constants; `shared/index.js` for the module's shared code), `modules/<m>/<submodule>/models/index.js` (tables, for foreign keys and joins) or `modules/<m>/index.js` (routers mounted elsewhere). The lint rule `local/module-boundaries` refuses any other path, and `npm run check:cycles` fails on an import cycle across modules (docs/DECISIONS.md AR-CQB-1, AR-CQB-2).
7. **Enum values** live once in `shared/constants` and are used by both the table and the validator.
8. **Shared helpers, one copy.** Names, amounts, counts, dates and times, CSV quoting, phone digits and small SQL helpers come from `common/utils/*.util.js`, `common/database/sql.js`, `common/export/csv.js`, `common/messaging/phone.js` and `common/validation/schemas.js`; a module never declares its own `fullName`, `plural`, `formatMoney`, `groupBy`… (lint `no-restricted-syntax`, docs/DECISIONS.md AR-CQS-2). Business helpers several modules need live in the owning module's `shared/` and its `shared/index.js`.
9. **Small files.** Lint warns when a file in `src/` passes 450 code lines and fails over 700; split by responsibility (reads/queries, pure rules, orchestration), keeping the original file as the entry that assembles the service (AR-CQS-1, AR-CQS-3).

### Adding a submodule (e.g. `academics/attendance`)

1. Create `models/`, `repositories/`, `services/`, `controllers/`, `validators/`, `permissions/`, `routes/` and `index.js` (copy `academics/classes` as a template).
2. Register the model in `src/database.schema.js` and run `npm run db:generate -- --name attendance`.
3. Mount the router in `modules/academics/index.js` (import `./attendance/routes/attendance.routes.js` directly; the submodule's `index.js` exports only what other code calls). For a new module, mount it in `src/routes.js`, give it an activity tab (`router.use("/activity", activityRoutes("<module>"))`, first in its router), and register any jobs in `src/jobs.js`.
4. Add a test suite in `test/suites/` and list it in `test/suites/index.js` with the suites it `requires` (prefer `test/helpers/fixtures.js` for data another suite would otherwise make); put pure rules (calculations, formats) under unit tests in `test/unit/<module>/`.
5. Run `npm run docs:endpoints`, and describe the tables in `docs/DATA_MODEL.md`.
