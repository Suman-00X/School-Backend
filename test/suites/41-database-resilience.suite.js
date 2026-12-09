import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { after, before, describe, it } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { h, world, request, get, post, person } from "../helpers/harness.js";

/* AUD-001: code inside a transaction never takes a second connection from its school's pool,
   and every database wait is bounded. Before the fix five concurrent payments (or refreshes)
   in one school each held a connection and waited for a second one, for ever: the whole
   school froze. These tests run more than five at once and expect quick, correct answers. */

const A = "/api/v1/academics";
const F = "/api/v1/finance";
const AUTH = "/api/v1/auth";
const t = {};

/* Application modules load after the harness has set the environment */
let env, db, transaction, nextSequence;
const load = async () => {
  env ??= (await import("../../src/common/config/env.config.js")).default;
  ({ db, transaction } = await import("../../src/common/database/postgres.js"));
  ({ nextSequence } = await import("../../src/common/sequences/sequence.service.js"));
};

const tenancy = () => h.modules.tenancy;
const other = () => h.otherTenant.id;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* Fire all at once -> { results, ms } */
const burst = async calls => {
  const started = Date.now();
  const results = await Promise.all(calls.map(call => call()));
  return { results, ms: Date.now() - started };
};

/* A request of another user of the same school, sent while a burst runs: answered quickly */
const bystander = async () => {
  await sleep(20);
  const started = Date.now();
  const res = await request("GET", `${A}/classes`);
  return { status: res.status, ms: Date.now() - started };
};

/* Re-open the other school's connections with these settings for fn, then restore them */
const withSchoolPool = async (settings, fn) => {
  await load();
  const saved = { poolMaxPerTenant: env.tenancy.poolMaxPerTenant, postgres: { ...env.postgres } };
  if (settings.max) env.tenancy.poolMaxPerTenant = settings.max;
  Object.assign(env.postgres, settings.postgres ?? {});
  await tenancy().forgetTenantRecord(other());
  try {
    return await fn();
  } finally {
    env.tenancy.poolMaxPerTenant = saved.poolMaxPerTenant;
    Object.assign(env.postgres, saved.postgres);
    await tenancy().forgetTenantRecord(other());
  }
};
const inOther = fn => tenancy().runInTenant(other(), fn);

describe("database: concurrent payments and refreshes in one school (AUD-001)", () => {
  it("bills three students of a section of their own", async () => {
    await load();
    const cls = (await get(`${A}/classes?limit=100`)).data.find(c => c.className === "Class 8");
    const section = (await post(`${A}/sections`, { classId: cls.id, sectionName: "P" })).data;
    const studentIds = [];
    for (const key of ["pool1", "pool2", "pool3"]) {
      const admitted = await post("/api/v1/users/students", {
        user: person(key),
        parents: [],
        noGuardianReason: "Test pupil",
        enrollment: { academicYearId: world.y1.id, sectionId: section.id }
      });
      studentIds.push(admitted.data.id);
    }
    const plan = await post(`${F}/installment-plans`, {
      name: "Pool test annual",
      installments: [{ name: "Annual", dueDate: "2026-12-01", sharePercent: 100 }]
    });
    const structure = await post(`${F}/fee-structures`, {
      name: "Pool test fees",
      classId: cls.id,
      items: [{ feeHeadId: world.tuition.id, amount: 3000 }],
      installmentPlanIds: [plan.data.id],
      defaultInstallmentPlanId: plan.data.id,
      chargesLateFee: false
    });
    t.invoices = (
      await post(`${F}/invoices/generation`, { feeStructureId: structure.data.id, studentIds })
    ).data.invoices;
    assert.equal(t.invoices.length, 3);
    for (const invoice of t.invoices) assert.equal((await get(`${F}/invoices/${invoice.id}`)).data.balance, 3000);
  });

  it("takes 12 counter payments of the whole balance at once: one pays, the rest are refused, quickly", async () => {
    const [invoice] = t.invoices;
    const pay = () =>
      request("POST", `${F}/invoices/${invoice.id}/payments`, {
        as: h.tokens.office,
        body: { amount: 3000, method: "CASH" }
      });
    const [{ results, ms }, watcher] = await Promise.all([burst(Array.from({ length: 12 }, () => pay)), bystander()]);
    assert.deepEqual(
      results.map(r => r.status).sort(),
      [201, ...Array(11).fill(422)],
      JSON.stringify(results.map(r => r.body?.message))
    );
    assert.ok(ms < 5000, `the burst took ${ms} ms`);
    assert.equal(watcher.status, 200);
    assert.ok(watcher.ms < 5000, `another request of the school took ${watcher.ms} ms`);
    const paid = (await get(`${F}/invoices/${invoice.id}`)).data;
    assert.deepEqual([paid.status, paid.balance, paid.payments.length], ["PAID", 0, 1]);
  });

  it("takes 12 partial counter payments on two invoices at once, each with its own receipt", async () => {
    const [, second, third] = t.invoices;
    /* Identical on purpose (the pool burst); confirmDuplicate passes the duplicate guard (AUD-012) */
    const pay = invoiceId => () =>
      request("POST", `${F}/invoices/${invoiceId}/payments`, {
        as: h.tokens.office,
        body: { amount: 100, method: "CASH", confirmDuplicate: true }
      });
    const { results, ms } = await burst([
      ...Array.from({ length: 6 }, () => pay(second.id)),
      ...Array.from({ length: 6 }, () => pay(third.id))
    ]);
    assert.deepEqual(
      results.map(r => r.status),
      Array(12).fill(201),
      JSON.stringify(results.map(r => r.body?.message))
    );
    assert.ok(ms < 5000, `the burst took ${ms} ms`);
    const receipts = results.map(r => r.body.data.receiptNumber);
    assert.equal(new Set(receipts).size, 12, "every payment has its own receipt number");
    for (const invoice of [second, third]) {
      const now = (await get(`${F}/invoices/${invoice.id}`)).data;
      assert.deepEqual([now.amountPaid, now.balance, now.status], [600, 2400, "PARTIALLY_PAID"]);
    }
  });

  it("settles one online payment once when 10 confirmations and 3 webhooks arrive together", async () => {
    const { keySecret, webhookSecret } = world.gatewayKeys;
    const { gatewaySignature: sign } = h.modules.gateway;
    const invoice = t.invoices[1];
    const order = await post(`${F}/invoices/${invoice.id}/payment-orders`, { amount: 2400 }, { as: h.tokens.office });
    const { orderId } = order.data;
    const confirm = () =>
      request("POST", `${F}/payments/confirmations`, {
        as: h.tokens.office,
        body: { orderId, paymentId: "pay_pool_1", signature: sign(keySecret, `${orderId}|pay_pool_1`) }
      });
    const body = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_pool_1", order_id: orderId, amount: 240000 } } }
    });
    const webhook = () =>
      request("POST", `/api/v1/public/payments/razorpay/${h.tenant.id}/webhook`, {
        as: null,
        raw: body,
        headers: { "x-razorpay-signature": sign(webhookSecret, body) }
      });
    const [{ results, ms }, watcher] = await Promise.all([
      burst([...Array.from({ length: 10 }, () => confirm), ...Array.from({ length: 3 }, () => webhook)]),
      bystander()
    ]);
    assert.deepEqual(
      results.map(r => r.status),
      Array(13).fill(200),
      JSON.stringify(results.map(r => r.body?.message))
    );
    assert.ok(ms < 5000, `the burst took ${ms} ms`);
    assert.ok(watcher.ms < 5000 && watcher.status === 200, `another request took ${watcher.ms} ms`);
    const paid = (await get(`${F}/invoices/${invoice.id}`)).data;
    assert.deepEqual([paid.status, paid.balance, paid.amountPaid], ["PAID", 0, 3000]);
    assert.equal(paid.payments.filter(p => p.status === "SUCCEEDED" && p.amount === 2400).length, 1);
  });

  it("rotates the refresh tokens of 10 sessions at once, and one session's only once", async () => {
    const account = person("poolrefresh");
    const staff = (await post("/api/v1/users/staff", { role: "STAFF", user: account })).data;
    await post(`${AUTH}/invitations`, { userIds: [staff.userId] }, {}, 200);
    const link = h.modules.outbox.email.filter(m => m.to === account.email).at(-1);
    const token = new URLSearchParams(new URL(/https?:\/\/\S+/.exec(link.text)[0]).hash.slice(1)).get("token");
    await post(`${AUTH}/password-resets`, { token, password: "Sunrise2026" }, { as: null }, 200);
    const sessions = [];
    for (let i = 0; i < 10; i++) {
      sessions.push(
        (
          await post(
            `${AUTH}/login`,
            { schoolCode: "TST", email: account.email, password: "Sunrise2026" },
            { as: null }
          )
        ).data
      );
    }
    const refresh = refreshToken => () => request("POST", `${AUTH}/refresh`, { as: null, body: { refreshToken } });

    const many = await burst(sessions.map(session => refresh(session.refreshToken)));
    assert.deepEqual(
      many.results.map(r => r.status),
      Array(10).fill(200),
      JSON.stringify(many.results.map(r => r.body?.message))
    );
    assert.ok(many.ms < 5000, `10 refreshes took ${many.ms} ms`);

    const same = await burst(Array.from({ length: 8 }, () => refresh(many.results[0].body.data.refreshToken)));
    assert.deepEqual(same.results.map(r => r.status).sort(), [200, ...Array(7).fill(401)]);
    assert.ok(same.ms < 5000, `8 refreshes of one session took ${same.ms} ms`);
    const winner = same.results.find(r => r.status === 200).body.data;
    await post(`${AUTH}/refresh`, { refreshToken: winner.refreshToken }, { as: null }, 200);
  });
});

describe("database: transactions keep to one connection (AUD-001)", () => {
  it("runs a transaction that reads without its handle on a pool of one connection", async () => {
    await withSchoolPool({ max: 1 }, () =>
      inOther(async () => {
        const started = Date.now();
        const admins = await transaction(async tx => {
          await tx.execute(sql`select 1`);
          /* No handle: `db` (as in a repository called without { dbc }) is the transaction */
          const [found] = await db.select().from(h.schema.users).where(eq(h.schema.users.role, "ADMIN")).limit(1);
          const related = await db.query.users.findFirst({ where: eq(h.schema.users.id, found.id) });
          return [found, related];
        });
        assert.equal(admins[0].email, "admin@other.school");
        assert.equal(admins[1].id, admins[0].id);
        assert.ok(Date.now() - started < 2000);
      })
    );
  });

  it("runs 6 such transactions at once on a pool of two", async () => {
    await withSchoolPool({ max: 2 }, () =>
      inOther(async () => {
        const { results, ms } = await burst(
          Array.from(
            { length: 6 },
            () => () =>
              transaction(async tx => {
                await tx.execute(sql`select pg_sleep(0.05)`);
                return (await db.select({ id: h.schema.users.id }).from(h.schema.users).limit(1)).length;
              })
          )
        );
        assert.deepEqual(results, Array(6).fill(1));
        assert.ok(ms < 3000, `took ${ms} ms`);
      })
    );
  });

  it("makes a transaction inside a transaction a savepoint, and hands the pool back after commit", async () => {
    const scope = `aud001-${Date.now()}`;
    const { serialCounters } = await import("../../src/common/database/platform.schema.js");
    const counter = () =>
      db
        .select({ seq: serialCounters.seq })
        .from(serialCounters)
        .where(and(eq(serialCounters.tenantId, other()), eq(serialCounters.scope, scope)));
    await inOther(async () => {
      let deferred;
      await transaction(async () => {
        assert.equal(tenancy().inTransaction(), true);
        await assert.rejects(
          transaction(async () => {
            await nextSequence(other(), scope);
            throw new Error("inner fails");
          }),
          /inner fails/
        );
        /* The inner rollback undid only the inner work: the outer transaction goes on */
        assert.equal(await nextSequence(other(), scope), 1);
        /* Savepoints started side by side take turns on the one connection */
        const numbers = await Promise.all([1, 2, 3].map(() => transaction(() => nextSequence(other(), scope))));
        assert.deepEqual(numbers.sort(), [2, 3, 4]);
        deferred = sleep(30).then(() => tenancy().inTransaction());
      });
      assert.equal(await deferred, false, "work started in the transaction uses the pool once it has ended");
      assert.deepEqual(await counter(), [{ seq: 4 }]);
    });
  });
});

describe("database: every wait is bounded (AUD-001)", () => {
  it("sets the server-side limits on the platform pool and the schools' pools", async () => {
    const { platformDb } = tenancy();
    const show = async (database, name) => (await database.execute(sql.raw(`show ${name}`))).rows[0][name];
    assert.equal(await show(platformDb(), "statement_timeout"), "30s");
    assert.equal(await show(platformDb(), "lock_timeout"), "10s");
    assert.equal(await show(platformDb(), "idle_in_transaction_session_timeout"), "30s");
    await inOther(async () => assert.equal(await show(db, "lock_timeout"), "10s"));

    /* Behind a transaction-mode pooler: SET LOCAL in every transaction, nothing per session */
    await withSchoolPool({ postgres: { timeoutsVia: "transaction", lockTimeoutMs: 1234 } }, () =>
      inOther(async () => {
        assert.equal(await transaction(() => show(db, "lock_timeout")), "1234ms");
        assert.equal(await show(db, "lock_timeout"), "0");
      })
    );
  });

  it("answers 503 with Retry-After when no connection frees up in time, then recovers", async () => {
    await withSchoolPool({ max: 1, postgres: { connectionTimeoutMs: 300 } }, async () => {
      const holder = inOther(() => transaction(tx => tx.execute(sql`select pg_sleep(1.2)`)));
      await sleep(100);
      const started = Date.now();
      const busy = await request("GET", `${A}/academic-years`, { as: h.tokens.otherAdmin });
      assert.equal(busy.status, 503, JSON.stringify(busy.body));
      assert.equal(busy.body.error.code, "SERVICE_UNAVAILABLE");
      assert.equal(busy.headers.get("retry-after"), "2");
      assert.ok(Date.now() - started < 1100, `answered after ${Date.now() - started} ms`);
      /* The school of the test user is not affected */
      await get(`${A}/academic-years`);
      await holder;
      await get(`${A}/academic-years`, { as: h.tokens.otherAdmin });
    });
  });

  it("answers 409 when a row stays locked longer than the lock limit", async () => {
    await withSchoolPool({ postgres: { lockTimeoutMs: 300 } }, async () => {
      const holder = await h.otherPool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT id FROM tenants FOR UPDATE");
        const started = Date.now();
        const locked = await request("PATCH", "/api/v1/administration/settings", {
          as: h.tokens.otherAdmin,
          body: { description: "Changed while locked" }
        });
        assert.equal(locked.status, 409, JSON.stringify(locked.body));
        assert.equal(
          locked.body.message,
          "Someone else is changing this record right now. Please try again in a moment."
        );
        assert.ok(Date.now() - started < 2000);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
    });
  });
});

/* AUD-004: a database connection that the server ends (an administrator, a failover, the
   idle-in-transaction limit) fails the one request that used it. Before the fix a client
   checked out by a transaction had no 'error' listener: its error was an uncaught exception,
   which ends the API process (the test runner catches it, so it is watched for here). */
describe("database: a lost connection fails one request, never the process (AUD-004)", () => {
  const uncaught = [];
  const watch = error => uncaught.push(error);
  before(() => process.on("uncaughtExceptionMonitor", watch));
  after(() => process.off("uncaughtExceptionMonitor", watch));

  const terminate = pid => h.platformPool.query("SELECT pg_terminate_backend($1)", [pid]);
  const pidOf = async database => (await database.execute(sql`select pg_backend_pid() as pid`)).rows[0].pid;
  const bothSchoolsAnswer = async () => {
    await get(`${A}/academic-years`, { as: h.tokens.otherAdmin });
    await get(`${A}/academic-years`);
    assert.deepEqual(
      uncaught.map(error => error.message),
      [],
      "no uncaught exception (the API process would have exited)"
    );
  };

  it("keeps serving after an idle pooled connection is terminated", async () => {
    await load();
    await terminate(await inOther(() => pidOf(db)));
    await sleep(50);
    await bothSchoolsAnswer();
  });

  it("fails only the transaction whose connection is terminated while it waits between statements", async () => {
    const { databaseFailure } = await import("../../src/common/database/connectionErrors.js");
    let reportPid;
    const pid = new Promise(resolve => (reportPid = resolve));
    const work = inOther(() =>
      transaction(async tx => {
        reportPid(await pidOf(tx));
        await sleep(300);
        return tx.execute(sql`select 1`);
      })
    );
    await terminate(await pid);
    const error = await work.then(
      () => null,
      failure => failure
    );
    assert.ok(error, "the transaction fails");
    assert.equal(databaseFailure(error), "connection");
    await bothSchoolsAnswer();
  });

  it("answers 503 to the request whose connection is terminated mid-statement", async () => {
    const database = (await h.otherPool.query("SELECT current_database() AS name")).rows[0].name;
    const holder = await h.otherPool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM tenants FOR UPDATE");
      const pending = request("PATCH", "/api/v1/administration/settings", {
        as: h.tokens.otherAdmin,
        body: { description: "Changed while its connection is ended" }
      });
      let waiter;
      for (let i = 0; i < 100 && !waiter; i++) {
        await sleep(20);
        [waiter] = (
          await h.platformPool.query(
            "SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
            [database]
          )
        ).rows;
      }
      assert.ok(waiter, "the request waits for the row lock");
      await terminate(waiter.pid);
      const res = await pending;
      assert.equal(res.status, 503, JSON.stringify(res.body));
      assert.equal(res.body.error.code, "SERVICE_UNAVAILABLE");
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await bothSchoolsAnswer();
  });

  it("does not exit the process for a lost connection that reached no listener", async () => {
    const { uncaughtExceptionHandler } = await import("../../src/common/observability/processGuards.js");
    let exitCode = null;
    const handle = uncaughtExceptionHandler("test", { exit: code => (exitCode = code) });
    await handle(
      Object.assign(new Error("terminating connection due to administrator command"), {
        code: "57P01",
        severity: "FATAL"
      })
    );
    await handle(new Error("Connection terminated unexpectedly"));
    assert.equal(exitCode, null);
    await handle(new TypeError("a real programming error"));
    assert.equal(exitCode, 1);
  });

  it("reports a saturated school in /ready, the metrics and the log, and stays ready", async () => {
    const { logger } = await import("../../src/common/logging/logger.js");
    const warnings = [];
    const warn = logger.warn;
    logger.warn = (fields, message) => warnings.push({ fields, message });
    try {
      await withSchoolPool({ max: 1, postgres: { saturationMs: 100, connectionTimeoutMs: 3000 } }, async () => {
        const holder = inOther(() => transaction(tx => tx.execute(sql`select pg_sleep(0.8)`)));
        await sleep(50);
        const waiter = inOther(() => db.execute(sql`select 1`));
        await sleep(250);

        const ready = await get("/ready", { as: null });
        assert.equal(ready.data.postgres, true);
        const [school] = ready.data.schools.saturated;
        assert.deepEqual([school.tenantId, school.waiting, school.max], [other(), 1, 1]);
        assert.ok(school.longestWaitMs >= 100);
        const metrics = await request("GET", "/metrics", { as: "test-metrics-token" });
        assert.match(metrics.buffer.toString(), /^school_pg_pools_saturated 1$/m);

        await Promise.all([holder, waiter]);
        assert.deepEqual((await get("/ready", { as: null })).data.schools.saturated, []);
      });
    } finally {
      logger.warn = warn;
    }
    const logged = warnings.find(w => w.message === "Database pool saturated: requests wait for a connection");
    assert.ok(logged, "a warning names the school");
    assert.equal(logged.fields.tenantId, other());
    assert.ok(logged.fields.waitedMs >= 100);
  });
});

/* AUD-088: above TENANT_MAX_OPEN schools per process, the least recently used pool used to
   be ended even while a request was using it ("Cannot use a pool after calling end on the
   pool"), and the school being opened waited for it to drain. */
describe("database: only idle schools' connections are closed over the cap (AUD-088)", () => {
  const withCap = async (cap, fn) => {
    await load();
    const saved = env.tenancy.maxOpenTenants;
    env.tenancy.maxOpenTenants = cap;
    try {
      return await fn();
    } finally {
      env.tenancy.maxOpenTenants = saved;
    }
  };
  const databaseName = async () => (await db.execute(sql`select current_database() as name`)).rows[0].name;
  /* A request or job that runs two statements with a pause between them */
  const twoStatements = (tenantId, pause) =>
    tenancy().runInTenant(tenantId, async () => {
      await db.execute(sql`select 1`);
      await pause();
      return databaseName();
    });

  it("keeps a running school's connections when another school opens over the cap", async () => {
    await withCap(1, async () => {
      const running = twoStatements(h.tenant.id, () => db.execute(sql`select pg_sleep(0.4)`));
      await sleep(100);
      const started = Date.now();
      assert.equal(await tenancy().runInTenant(other(), databaseName), "school_oth");
      const waited = Date.now() - started;
      assert.equal(await running, "school_tst");
      assert.ok(waited < 250, `the other school waited ${waited} ms for the first one`);
      await sleep(20);
      assert.equal(tenancy().poolStats().schools, 1, "the school that went idle was closed afterwards");
    });
  });

  it("serves two schools alternating under load on a cap of one", async () => {
    await withCap(1, async () => {
      const runs = await Promise.all(
        Array.from({ length: 40 }, async (_, i) => {
          await sleep(i * 15);
          return twoStatements(i % 2 ? other() : h.tenant.id, () => sleep(30));
        })
      );
      assert.deepEqual(
        runs,
        Array.from({ length: 40 }, (_, i) => (i % 2 ? "school_oth" : "school_tst"))
      );
      const responses = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          request("GET", `${A}/academic-years`, i % 2 ? { as: h.tokens.otherAdmin } : {})
        )
      );
      assert.deepEqual(
        responses.map(r => r.status),
        Array(40).fill(200)
      );
    });
  });
});

/* AUD-085: useDb(..., { useCache: true }) kept every school's MongoDB handle in the shared
   connection's caches after its pool was closed */
describe("database: a closed school's MongoDB handle is not kept (AUD-085)", () => {
  it("drops the handle from the shared connection's caches and opens a fresh one next time", async () => {
    await load();
    const mongoose = (await import("mongoose")).default;
    const saved = env.tenancy.maxOpenTenants;
    env.tenancy.maxOpenTenants = 1;
    try {
      const first = await tenancy().runInTenant(h.tenant.id, () => tenancy().tenantMongo());
      const second = await tenancy().runInTenant(other(), () => tenancy().tenantMongo());
      await sleep(20);
      const shared = mongoose.connection;
      if (first !== shared) {
        assert.ok(!Object.values(shared.relatedDbs).includes(first), "not in relatedDbs");
        assert.ok(!shared.otherDbs.includes(first), "not in otherDbs");
      }
      assert.ok(Object.values(shared.relatedDbs).includes(second), "the open school's handle stays cached");
      const again = await tenancy().runInTenant(h.tenant.id, async () => {
        const handle = tenancy().tenantMongo();
        await handle.db.collection("jobclaims").countDocuments();
        return handle;
      });
      assert.notEqual(again, first, "a fresh handle after the school was closed");
    } finally {
      env.tenancy.maxOpenTenants = saved;
    }
  });
});

/* AUD-048: production runs with autoIndex off, so a school created between two
   `mongo:sync-indexes` runs had no MongoDB index at all, the unique ones included. */
describe("provisioning: a new school gets its MongoDB indexes (AUD-048)", () => {
  it("builds every model's indexes for a school created with autoIndex off, as in production", async () => {
    const mongoose = (await import("mongoose")).default;
    const provisioning = await import("../../src/common/tenancy/provisioning.js");
    const { modelsOn } = await import("../../src/common/database/mongo.js");
    const { claimOnce } = await import("../../src/common/jobs/claims.js");
    const saved = mongoose.connection.config.autoIndex;
    mongoose.connection.config.autoIndex = false;
    try {
      t.indexSchool = (await provisioning.provisionTenant({ code: "IDX", name: "Index School" })).record;
      await tenancy().runInTenant(t.indexSchool.id, async () => {
        const connection = tenancy().tenantMongo();
        assert.equal(connection.config.autoIndex, false, "nothing is built automatically on this school");
        const indexesOf = async collection =>
          (await connection.db.collection(collection).indexes()).map(index => [index.name, Boolean(index.unique)]);
        assert.ok((await indexesOf("jobclaims")).some(([name, unique]) => name === "key_1" && unique));
        assert.ok(
          (await indexesOf("report_snapshots")).some(
            ([name, unique]) => name === "tenantId_1_publicationId_1_studentId_1" && unique
          )
        );
        for (const model of modelsOn(connection)) {
          if (!model.schema.indexes().length) continue;
          const built = await indexesOf(model.collection.collectionName);
          assert.ok(built.length > 1, `${model.modelName} has its declared indexes`);
        }
        assert.equal(await claimOnce("aud-048"), true);
        assert.equal(await claimOnce("aud-048"), false);
      });
      /* Safe to run again */
      assert.ok((await provisioning.buildTenantMongoIndexes(t.indexSchool.id)).includes("JobClaim"));
    } finally {
      mongoose.connection.config.autoIndex = saved;
    }
  });
});

/* AUD-047: provisioning used to adopt any existing database silently, accepted connection
   strings that named no database or another school's, and could not finish a school whose
   creation stopped after it was registered. */
describe("provisioning: checks before creating anything, and a run that can be finished (AUD-047)", () => {
  const provisioning = () => import("../../src/common/tenancy/provisioning.js");
  const pg = () => import("pg").then(module => module.default);
  /* -> [status, message] of the refusal */
  const refusal = async promise => {
    try {
      await promise;
    } catch (error) {
      return [error.status, error.message];
    }
    assert.fail("expected a refusal");
  };
  /* Fixtures and checks run as the database owner: with TEST_DB_ROLE=app the runtime role may
     not create tables, which is the point of that role */
  const urlOf = async database => (await import("../../src/common/tenancy/adminUrls.js")).adminUrlFor(database);
  const onDatabase = async (database, sqlText, params) => {
    const client = new (await pg()).Client({ connectionString: await urlOf(database) });
    await client.connect();
    try {
      return await client.query(sqlText, params);
    } finally {
      await client.end();
    }
  };
  const registered = async code =>
    (await h.platformPool.query("SELECT id FROM platform_tenants WHERE code = $1", [code])).rows[0]?.id;
  const databaseExists = async name =>
    (await h.platformPool.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount === 1;

  it("stops start-up when a school database URL template has no {database}", async () => {
    const { withDatabasePlaceholder } = await import("../../src/common/config/env.config.js");
    assert.equal(
      withDatabasePlaceholder("postgres://u:p@db.example.com:5432/school_platform?sslmode=require"),
      "postgres://u:p@db.example.com:5432/{database}?sslmode=require"
    );
    /* A string the URL parser refuses used to stay as it was: every school in one database */
    assert.equal(
      withDatabasePlaceholder("mongodb://h1:27017,h2:27017/school_platform?replicaSet=rs"),
      "mongodb://h1:27017,h2:27017/{database}?replicaSet=rs"
    );
    const start = async template => {
      try {
        await promisify(execFile)(
          process.execPath,
          ["--input-type=module", "-e", 'await import("./src/common/config/env.config.js")'],
          {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env: { ...process.env, TENANT_DATABASE_URL_TEMPLATE: template }
          }
        );
        return "started";
      } catch (error) {
        return /TENANT_DATABASE_URL_TEMPLATE must contain \{database\}/.test(error.stderr) ? "refused" : error.stderr;
      }
    };
    assert.equal(await start("postgres://u:p@db.example.com/one_database"), "refused");
    assert.equal(await start("postgres://u:p@db.example.com/{database}"), "started");
  });

  it("refuses another school's database, the platform's, and strings that name no database", async () => {
    const { provisionTenant } = await provisioning();
    const school = { code: "BYO", name: "Own Database School" };
    const tst = await urlOf("school_tst");
    assert.deepEqual(await refusal(provisionTenant({ ...school, databaseUrl: tst })), [
      409,
      "That PostgreSQL database already belongs to school TST"
    ]);
    /* The same database under other credentials and options */
    const disguised = new URL(tst);
    disguised.username = "someone";
    disguised.password = "else";
    disguised.search = "?sslmode=disable";
    assert.deepEqual(await refusal(provisionTenant({ ...school, databaseUrl: disguised.toString() })), [
      409,
      "That PostgreSQL database already belongs to school TST"
    ]);
    assert.deepEqual(await refusal(provisionTenant({ ...school, databaseUrl: process.env.DATABASE_URL })), [
      409,
      "That PostgreSQL database is the platform registry, not a school's database"
    ]);
    const [status, message] = await refusal(provisionTenant({ ...school, databaseUrl: "postgres://db.example.com" }));
    assert.deepEqual(
      [status, message],
      [422, "databaseUrl must be a postgres:// connection string that names the school's database"]
    );
    assert.equal((await refusal(provisionTenant({ ...school, mongoUrl: "mongodb://db.example.com" })))[0], 422);
    assert.equal(await registered("BYO"), undefined);
    assert.equal(await databaseExists("school_byo"), false);
  });

  it("refuses a database that already holds data unless adopted, and never another school's", async () => {
    const { provisionTenant, migrateTenantDatabase } = await provisioning();
    await h.platformPool.query("CREATE DATABASE school_adp");
    await onDatabase("school_adp", "CREATE TABLE ledger_from_elsewhere (id int)");
    assert.deepEqual(await refusal(provisionTenant({ code: "ADP", name: "Adopted School" })), [
      409,
      "That PostgreSQL database is not empty (1 tables). To use it anyway, pass adopt (--adopt)"
    ]);
    assert.equal(await registered("ADP"), undefined);
    const adopted = await provisionTenant({ code: "ADP", name: "Adopted School", adopt: true });
    assert.equal(adopted.record.code, "ADP");

    /* A database left by another school (code OLD) never becomes a new one, adopt or not */
    await h.platformPool.query("CREATE DATABASE school_cpy");
    await migrateTenantDatabase(await urlOf("school_cpy"));
    await onDatabase("school_cpy", "INSERT INTO tenants (name, code) VALUES ('Old School', 'OLD')");
    for (const adopt of [false, true]) {
      assert.deepEqual(await refusal(provisionTenant({ code: "CPY", name: "Copy School", adopt })), [
        409,
        "That PostgreSQL database holds school OLD; it cannot become CPY"
      ]);
    }
    /* Nor does the database of a school with accounts, without adopt */
    await onDatabase("school_cpy", "UPDATE tenants SET code = 'CPY'");
    await onDatabase(
      "school_cpy",
      "INSERT INTO users (tenant_id, first_name, last_name, email, role) SELECT id, 'Old', 'Admin', 'old@cpy.school', 'ADMIN' FROM tenants"
    );
    assert.deepEqual(await refusal(provisionTenant({ code: "CPY", name: "Copy School" })), [
      409,
      "That PostgreSQL database already holds school CPY with 1 account. To register it as it is, pass adopt (--adopt)"
    ]);
  });

  it("refuses a MongoDB database that already holds collections, before creating anything", async () => {
    const mongoose = (await import("mongoose")).default;
    const { provisionTenant } = await provisioning();
    await mongoose.connection
      .useDb("school_mgo", { useCache: true })
      .db.collection("leftovers")
      .insertOne({ old: true });
    assert.deepEqual(await refusal(provisionTenant({ code: "MGO", name: "Mongo Leftovers School" })), [
      409,
      "That MongoDB database is not empty (1 collections). To use it anyway, pass adopt (--adopt)"
    ]);
    assert.equal(await databaseExists("school_mgo"), false);
  });

  it("picks up a school whose creation stopped before it was registered, and finishes one with resume", async () => {
    const { provisionTenant, migrateTenantDatabase } = await provisioning();
    /* An earlier attempt created, migrated and profiled the database, then stopped */
    await h.platformPool.query("CREATE DATABASE school_hlf");
    await migrateTenantDatabase(await urlOf("school_hlf"));
    const [{ id }] = (
      await onDatabase("school_hlf", "INSERT INTO tenants (name, code) VALUES ('Half Made School', 'HLF') RETURNING id")
    ).rows;
    const { record, resumed } = await provisionTenant({ code: "HLF", name: "Half Made School" });
    assert.deepEqual([record.id, resumed], [id, false]);

    assert.deepEqual(await refusal(provisionTenant({ code: "HLF", name: "Half Made School" })), [
      409,
      "A school with code HLF already exists. To finish creating it, run again with resume (--resume)"
    ]);
    assert.deepEqual(await refusal(provisionTenant({ code: "HLF", name: "Another School", resume: true })), [
      409,
      'School HLF is named "Half Made School", not "Another School": check the code'
    ]);
    const again = await provisionTenant({ code: "HLF", name: "Half Made School", resume: true });
    assert.deepEqual([again.record.id, again.profile.id, again.resumed], [id, id, true]);
  });

  it("create-school finishes a registered school without an admin when run with --resume", async () => {
    const run = async (...extra) => {
      const args = [
        "scripts/create-school.js",
        "--name",
        "Half Made School",
        "--code",
        "HLF",
        "--admin-email",
        "principal@hlf.school",
        "--admin-first",
        "Hema",
        "--admin-last",
        "Lal",
        ...extra
      ];
      try {
        const { stdout } = await promisify(execFile)(process.execPath, args, {
          cwd: path.resolve(import.meta.dirname, "../.."),
          env: { ...process.env, LOG_LEVEL: "silent" }
        });
        return { code: 0, stdout };
      } catch (error) {
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      }
    };
    const plain = await run();
    assert.equal(plain.code, 1);
    assert.match(
      plain.stderr,
      /a school with code HLF already exists\. To finish creating it, run again with resume \(--resume\)/
    );

    const finished = await run("--resume");
    assert.equal(finished.code, 0, finished.stderr);
    assert.match(finished.stdout, /^School finished: Half Made School \(HLF\)/m);
    assert.match(finished.stdout, /set-password\?school=HLF#token=/);
    /* Again (e.g. the email did not arrive): a new link replaces the first */
    assert.equal((await run("--resume")).code, 0);
    const tokens = await onDatabase(
      "school_hlf",
      "SELECT count(*) FILTER (WHERE used_at IS NULL)::int AS live, count(*)::int AS issued FROM auth_tokens"
    );
    assert.deepEqual(tokens.rows[0], { live: 1, issued: 2 });
  });

  it("leaves the extra schools suspended for the suites after this one", async () => {
    for (const code of ["IDX", "ADP", "HLF"]) {
      const id = await registered(code);
      await h.platformPool.query("UPDATE platform_tenants SET status = 'SUSPENDED' WHERE id = $1", [id]);
      await tenancy().forgetTenantRecord(id);
    }
  });
});

/* AUD-079: the connections a process may open grow with the schools it serves; the number is
   now computed and logged at start-up, with a warning above PG_CONNECTION_CEILING. */
describe("database: the connection budget is logged at start-up (AUD-079)", () => {
  it("computes TENANT_MAX_OPEN x TENANT_POOL_MAX + PG_POOL_MAX and warns above the ceiling", async () => {
    await load();
    const { logger } = await import("../../src/common/logging/logger.js");
    const lines = [];
    const saved = { warn: logger.warn, info: logger.info, ceiling: env.postgres.connectionCeiling };
    logger.warn = (fields, message) => lines.push(["warn", fields, message]);
    logger.info = (fields, message) => lines.push(["info", fields, message]);
    try {
      const budget = tenancy().logConnectionBudget();
      /* The defaults fit the default ceiling (O1) */
      assert.deepEqual(budget, { perProcess: 100, schools: 30, perSchool: 3, platform: 10, ceiling: 100 });
      env.postgres.connectionCeiling = 60;
      tenancy().logConnectionBudget();
      env.postgres.connectionCeiling = 300;
      tenancy().logConnectionBudget();
    } finally {
      Object.assign(logger, { warn: saved.warn, info: saved.info });
      env.postgres.connectionCeiling = saved.ceiling;
    }
    assert.deepEqual(
      lines.map(([level, , message]) => [level, message.split(":")[0]]),
      [
        ["info", "PostgreSQL connection budget"],
        [
          "warn",
          "This process may open 100 PostgreSQL connections (TENANT_MAX_OPEN 30 x TENANT_POOL_MAX 3 + PG_POOL_MAX 10), above PG_CONNECTION_CEILING 60"
        ],
        ["info", "PostgreSQL connection budget"]
      ]
    );
  });
});
