/* Load test (AUD-095): one API process on throwaway in-memory databases, a school seeded at a
   realistic size, then the pages a school opens most, each under concurrent load, against the
   budget in docs/PERFORMANCE.md. Local only: it starts its own databases, never reads .env
   and may only connect to this machine (test/helpers/test-env.js), so it cannot reach the
   cloud. No extra dependencies: requests are sent with fetch.

     npm run load-test                                  1,500 students, 10 s per scenario
     npm run load-test -- --students 3000 --concurrency 20 --seconds 20
     npm run load-test -- --check                       exit 1 when a budget is missed
     npm run load-test -- --json results.json           also write the figures as JSON
     npm run load-test -- --only attendance             only the pages whose name contains the text

   Volume (--students N, default 1,500): classes 1-12, one section per 30 students, 40 teachers,
   every student admitted through the API with a parent (as an office would), then a register
   for every school day of the current year so far, written in bulk (about 92% present).
   Seeding 1,500 students takes under half a minute. */
import "../test/helpers/test-env.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import jwt from "jsonwebtoken";
import pg from "pg";
import { startInMemoryDatabases } from "./lib/inMemoryDatabases.js";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const STUDENTS = Number(option("students", 1500));
const CONCURRENCY = Number(option("concurrency", 10));
const SECONDS = Number(option("seconds", 10));
const CHECK = args.includes("--check");
const JSON_OUT = option("json", null);
const ONLY = option("only", null);
const PER_SECTION = 30;
const TEACHERS = 40;

/* p95 budget per scenario, in ms, at --concurrency 10 on a developer laptop (docs/PERFORMANCE.md) */
const BUDGET = {
  "sign-in check (GET /me)": 50,
  "students list (page of 50)": 150,
  "student profile": 100,
  "sections list": 100,
  "attendance register (a section's day)": 150,
  "attendance summary (a section's year)": 300,
  "low attendance (whole school)": 1000,
  "dashboard overview": 500,
  "attendance dashboard": 1000
};

const log = (...line) => console.log(...line);

/* ---------- the server ---------- */

const databases = await startInMemoryDatabases();
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "school-load-files-"));
Object.assign(process.env, {
  DATABASE_URL: databases.databaseUrl,
  POSTGRES_ADMIN_URL: databases.adminUrl,
  MONGO_URI: databases.mongoUri,
  JWT_SECRET: "load-test-secret",
  EMAIL_DRIVER: "memory",
  SMS_DRIVER: "memory",
  PAYMENT_PROVIDER: "mock",
  STORAGE_DRIVER: "local",
  STORAGE_LOCAL_DIR: storageDir,
  RATE_LIMIT_MAX: "100000000",
  RATE_LIMIT_USER_MAX: "100000000",
  AUTH_RATE_LIMIT_MAX: "100000000"
});

const { startInfrastructure, stopInfrastructure } = await import("../src/bootstrap.js");
await startInfrastructure();
const { migratePlatformDatabase, provisionTenant } = await import("../src/common/tenancy/provisioning.js");
const { runInTenant } = await import("../src/common/tenancy/context.js");
const { schoolAdminUrl } = await import("../src/common/tenancy/adminUrls.js");
const { db } = await import("../src/common/database/postgres.js");
const { users } = await import("../src/database.schema.js");
const { accountDirectory } = await import("../src/modules/users/accounts/index.js");
const { todayIn, addDays, isoWeekday } = await import("../src/common/utils/date.util.js");

await migratePlatformDatabase();
const school = await provisionTenant({ code: "LOAD", name: "Load Test School" });
const tenantId = school.profile.id;
const [admin] = await runInTenant(tenantId, () =>
  db
    .insert(users)
    .values({ tenantId, firstName: "Load", lastName: "Admin", email: "admin@load.example", role: "ADMIN" })
    .returning()
);
await accountDirectory.rebuildAll();
const token = jwt.sign(
  { userId: admin.id, tenantId, role: "ADMIN", typ: "access", sid: crypto.randomUUID(), iatMs: Date.now() },
  "load-test-secret",
  { expiresIn: "2h" }
);

const app = (await import("../src/app.js")).default;
const server = app.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const api = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${JSON.stringify(json)?.slice(0, 300)}`);
  return json.data;
};

/* Runs fn over items, `width` at a time */
const inParallel = async (items, width, fn) => {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) {
        const index = next++;
        await fn(items[index], index);
      }
    })
  );
};

/* ---------- the school, at volume ---------- */

const started = performance.now();
const today = todayIn("Asia/Kolkata");
/* The school year that contains today: 1 Apr to 31 Mar */
const startYear = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
const year = await api("POST", "/api/v1/academics/academic-years", {
  startDate: `${startYear}-04-01`,
  endDate: `${startYear + 1}-03-31`,
  isCurrent: true
});
const classes = await api("POST", "/api/v1/academics/classes/bulk", {
  classes: Array.from({ length: 12 }, (_, i) => ({ className: `Class ${i + 1}`, classOrder: i + 1 }))
});
const sectionCount = Math.max(1, Math.ceil(STUDENTS / PER_SECTION));
const sections = await api("POST", "/api/v1/academics/sections/bulk", {
  sections: Array.from({ length: sectionCount }, (_, i) => ({
    classId: classes[i % classes.length].id,
    sectionName: String.fromCharCode(65 + Math.floor(i / classes.length))
  }))
});
const person = key => ({ firstName: `F${key}`, lastName: `L${key}`, email: `${key}@load.example` });
await inParallel(
  Array.from({ length: TEACHERS }, (_, i) => i),
  8,
  i => api("POST", "/api/v1/users/teachers", { user: person(`teacher${i}`) })
);
const students = [];
await inParallel(
  Array.from({ length: STUDENTS }, (_, i) => i),
  16,
  async i => {
    const student = await api("POST", "/api/v1/users/students", {
      user: person(`student${i}`),
      parents: [{ user: person(`parent${i}`), relation: "MOTHER", isPrimaryContact: true }],
      enrollment: { academicYearId: year.id, sectionId: sections[i % sections.length].id }
    });
    students.push(student);
    if (students.length % 250 === 0) log(`  ${students.length} students admitted`);
  }
);

/* A day register for every Monday-Saturday from the start of the year to yesterday */
const pool = new pg.Pool({ connectionString: schoolAdminUrl(school.record), max: 2 });
const lastDay = addDays(today, -1);
const days = [];
for (let day = year.startDate; day <= lastDay && day <= year.endDate; day = addDays(day, 1))
  if (isoWeekday(day) !== 7) days.push(day);
if (days.length) {
  await pool.query(
    `INSERT INTO attendance_sessions (tenant_id, academic_year_id, section_id, date, kind, taken_by)
     SELECT $1, $2, s.id, d.day::date, 'DAY', $3
     FROM unnest($4::uuid[]) AS s(id) CROSS JOIN unnest($5::date[]) AS d(day)`,
    [tenantId, year.id, admin.id, sections.map(s => s.id), days]
  );
  await pool.query(
    `INSERT INTO attendance_records
       (tenant_id, session_id, academic_year_id, section_id, student_id, date, kind, status)
     SELECT ses.tenant_id, ses.id, ses.academic_year_id, ses.section_id, e.student_id, ses.date, ses.kind,
            (CASE WHEN abs(hashtext(e.student_id::text || ses.id::text)) % 100 < 92 THEN 'PRESENT' ELSE 'ABSENT' END)::attendance_status
     FROM attendance_sessions ses
     JOIN student_enrollments e ON e.section_id = ses.section_id
     WHERE ses.tenant_id = $1`,
    [tenantId]
  );
  await pool.query("ANALYZE");
}
const records = Number((await pool.query("SELECT count(*) FROM attendance_records")).rows[0].count);
log(
  `Seeded: ${students.length} students and their parents, ${sections.length} sections, ${TEACHERS} teachers, ` +
    `${records.toLocaleString("en-IN")} attendance marks over ${days.length} days ` +
    `(${Math.round((performance.now() - started) / 1000)} s)`
);

/* ---------- the load ---------- */

const pick = list => list[Math.floor(Math.random() * list.length)];
const registerDay = days.at(-1) ?? today;
const scenarios = [
  ["sign-in check (GET /me)", () => "/api/v1/me"],
  [
    "students list (page of 50)",
    () => `/api/v1/users/students?limit=50&page=${1 + Math.floor(Math.random() * Math.ceil(STUDENTS / 50))}`
  ],
  ["student profile", () => `/api/v1/users/students/${pick(students).id}`],
  ["sections list", () => "/api/v1/academics/sections?limit=100"],
  [
    "attendance register (a section's day)",
    () => `/api/v1/academics/attendance/register?sectionId=${pick(sections).id}&date=${registerDay}`
  ],
  [
    "attendance summary (a section's year)",
    () => `/api/v1/academics/attendance/summary?sectionId=${pick(sections).id}&from=${year.startDate}&to=${registerDay}`
  ],
  ["low attendance (whole school)", () => "/api/v1/academics/attendance/low-attendance"],
  ["dashboard overview", () => "/api/v1/reports/dashboards/overview"],
  ["attendance dashboard", () => "/api/v1/reports/dashboards/attendance"]
];

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;

const run = async (name, url) => {
  /* A few requests first: connections opened, caches as they would be */
  for (let i = 0; i < 3; i++) await fetch(base + url(), { headers: { authorization: `Bearer ${token}` } });
  const times = [];
  let errors = 0;
  let firstError = null;
  const until = performance.now() + SECONDS * 1000;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (performance.now() < until) {
        const at = performance.now();
        const res = await fetch(base + url(), { headers: { authorization: `Bearer ${token}` } });
        const body = await res.text();
        times.push(performance.now() - at);
        if (!res.ok) {
          errors++;
          firstError ??= `${res.status} ${body.slice(0, 200)}`;
        }
      }
    })
  );
  times.sort((a, b) => a - b);
  return {
    name,
    requests: times.length,
    perSecond: Math.round(times.length / SECONDS),
    errors,
    p50: Math.round(percentile(times, 50)),
    p95: Math.round(percentile(times, 95)),
    p99: Math.round(percentile(times, 99)),
    max: Math.round(times.at(-1) ?? 0),
    budgetP95: BUDGET[name] ?? null,
    firstError
  };
};

log(`\nLoad: ${CONCURRENCY} concurrent requests for ${SECONDS} s per scenario (${os.cpus().length} CPUs)\n`);
const results = [];
for (const [name, url] of scenarios.filter(([name]) => !ONLY || name.includes(ONLY))) {
  const result = await run(name, url);
  result.withinBudget = result.errors === 0 && (result.budgetP95 === null || result.p95 <= result.budgetP95);
  results.push(result);
  log(
    `${result.withinBudget ? "ok  " : "SLOW"} ${name.padEnd(40)} ${String(result.perSecond).padStart(5)}/s  ` +
      `p50 ${String(result.p50).padStart(5)} ms  p95 ${String(result.p95).padStart(5)} ms  ` +
      `p99 ${String(result.p99).padStart(5)} ms  (budget p95 ${result.budgetP95} ms)` +
      (result.errors ? `  ${result.errors} errors, first: ${result.firstError}` : "")
  );
}

if (JSON_OUT)
  fs.writeFileSync(
    JSON_OUT,
    JSON.stringify(
      { students: STUDENTS, sections: sections.length, records, concurrency: CONCURRENCY, seconds: SECONDS, results },
      null,
      2
    )
  );

server.close();
await pool.end();
await stopInfrastructure();
await databases.stop();
fs.rmSync(storageDir, { recursive: true, force: true });

const missed = results.filter(result => !result.withinBudget);
if (missed.length) log(`\n${missed.length} scenario(s) over budget: ${missed.map(r => r.name).join(", ")}`);
process.exit(CHECK && missed.length ? 1 : 0);
