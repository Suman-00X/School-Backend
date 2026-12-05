import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import { h, request } from "../helpers/harness.js";
import { redisSkipReason } from "../helpers/redis.js";

/* A user written straight to the database, and an access token for one of its sessions */
const makeUser = async role => {
  const { db } = await import("../../src/common/database/postgres.js");
  const key = randomUUID().slice(0, 8);
  const [user] = await h.inSchool(() =>
    db
      .insert(h.schema.users)
      .values({ tenantId: h.tenant.id, firstName: "Live", lastName: key, email: `live-${key}@test.school`, role })
      .returning()
  );
  const sessionId = randomUUID();
  await h.pool.query(
    `INSERT INTO auth_sessions (id, tenant_id, user_id, refresh_hash, expires_at)
     VALUES ($1, $2, $3, 'x', now() + interval '1 day')`,
    [sessionId, h.tenant.id, user.id]
  );
  const token = jwt.sign(
    { userId: user.id, tenantId: h.tenant.id, role, sid: sessionId, typ: "access", iatMs: Date.now() },
    "test-secret",
    { expiresIn: "1h" }
  );
  return { user, sessionId, token };
};

const ME = "/api/v1/me/notifications/unread-count";
const forget = async userId => {
  const { forgetAccountState } = await import("../../src/common/auth/accountState.js");
  await forgetAccountState(h.tenant.id, userId);
};

describe("auth: live tokens follow the stored account (AUD-042)", () => {
  it("a role or status changed in the database ends live tokens once the cached state lapses", async () => {
    const { user, token } = await makeUser("TEACHER");
    assert.equal((await request("GET", ME, { as: token })).status, 200);

    /* Changed outside the API (a database console, a script) */
    await h.pool.query(`UPDATE users SET role = 'STAFF' WHERE id = $1`, [user.id]);
    /* What ACCOUNT_STATE_TTL_SECONDS (30 s) does by itself */
    await forget(user.id);
    const changed = await request("GET", ME, { as: token });
    assert.equal(changed.status, 401);
    assert.match(changed.body.message, /session has ended/);

    await h.pool.query(`UPDATE users SET role = 'TEACHER', status = 'BLOCKED' WHERE id = $1`, [user.id]);
    await forget(user.id);
    assert.equal((await request("GET", ME, { as: token })).status, 401);

    await h.pool.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [user.id]);
    await forget(user.id);
    assert.equal((await request("GET", ME, { as: token })).status, 200);
  });

  it("deactivation through the API ends the account's tokens at once", async () => {
    const { user, token } = await makeUser("STAFF");
    assert.equal((await request("GET", ME, { as: token })).status, 200);
    assert.equal((await request("DELETE", `/api/v1/users/${user.id}`)).status, 200);
    assert.equal((await request("GET", ME, { as: token })).status, 401);
  });

  it("while the shared cache is down, the session's own row decides: live passes, signed out is refused", async () => {
    const cacheModule = await import("../../src/common/cache/cache.js");
    const { user, sessionId, token } = await makeUser("TEACHER");
    const failing = await cacheModule.createRedisStore("redis://127.0.0.1:1", { commandTimeoutMs: 200 });
    const previous = cacheModule.swapCacheStore(failing);
    try {
      assert.equal((await request("GET", ME, { as: token })).status, 200);
      await h.pool.query(`UPDATE auth_sessions SET revoked_at = now() WHERE id = $1`, [sessionId]);
      assert.equal((await request("GET", ME, { as: token })).status, 401);
      /* A token whose session never existed */
      const forged = jwt.sign(
        {
          userId: user.id,
          tenantId: h.tenant.id,
          role: "TEACHER",
          sid: randomUUID(),
          typ: "access",
          iatMs: Date.now()
        },
        "test-secret",
        { expiresIn: "1h" }
      );
      assert.equal((await request("GET", ME, { as: forged })).status, 401);
    } finally {
      cacheModule.swapCacheStore(previous);
      await failing.quit();
    }
  });
});

const REDIS = process.env.TEST_REDIS_URL;
describe("shared state on a real Redis (AUD-042)", { skip: redisSkipReason() }, () => {
  it("rate-limit counts, revocation markers and sign-in counters are shared by every instance", async () => {
    const cacheModule = await import("../../src/common/cache/cache.js");
    const { strictRateLimit } = await import("../../src/common/http/security.js");
    const { revokeSession, isRevoked } = await import("../../src/common/auth/revocation.js");
    const redisStore = await cacheModule.createRedisStore(REDIS);
    const previous = cacheModule.swapCacheStore(redisStore);
    const name = `test-${randomUUID()}`;
    /* Two "instances": separate apps and limiters, the same limiter name */
    const instance = () => {
      const app = express();
      app.set("trust proxy", false);
      app.get("/x", strictRateLimit({ windowMs: 60_000, limit: 3, name }), (req, res) => res.json({ ok: true }));
      const server = app.listen(0, "127.0.0.1");
      return server;
    };
    const a = instance();
    const b = instance();
    try {
      await Promise.all([a, b].map(server => new Promise(resolve => server.once("listening", resolve))));
      const hit = server => fetch(`http://127.0.0.1:${server.address().port}/x`).then(res => res.status);
      assert.deepEqual([await hit(a), await hit(b), await hit(a)], [200, 200, 200]);
      assert.equal(await hit(b), 429, "the fourth request over both instances is refused");
      assert.ok((await redisStore.redis.keys(`ratelimit:${name}:*`)).length >= 1);

      const sid = randomUUID();
      await revokeSession(sid);
      assert.equal(await redisStore.redis.exists(`auth:session:${sid}:revoked`), 1);
      assert.equal(await isRevoked({ sid, userId: randomUUID(), iatMs: Date.now() }), true);

      const counted = await cacheModule.cache.increment(`test:signin:${sid}`, 60);
      assert.equal(counted.value, 1);
      assert.equal(await redisStore.redis.get(`test:signin:${sid}`), "1");
    } finally {
      a.close();
      b.close();
      cacheModule.swapCacheStore(previous);
      await redisStore.quit();
    }
  });
});
