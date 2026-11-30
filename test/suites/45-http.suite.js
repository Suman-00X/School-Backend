import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import express from "express";
import { h, request, tokenFor } from "../helpers/harness.js";

/* A small app with the API's limiter layout and small limits */
const limitedApp = async ({ anonymous, perUser }) => {
  const { anonymousRateLimit, userRateLimit } = await import("../../src/common/http/security.js");
  const jwt = (await import("jsonwebtoken")).default;
  const app = express();
  app.get("/health", (req, res) => res.json({ ok: true }));
  app.use(anonymousRateLimit({ limit: anonymous, name: `test-anon-${randomUUID()}` }));
  app.get("/public", (req, res) => res.json({ ok: true }));
  /* Stands in for authenticate */
  const signedIn = (req, res, next) => {
    const payload = jwt.verify(req.headers.authorization.slice(7), "test-secret");
    req.context = { tenantId: payload.tenantId, userId: payload.userId };
    next();
  };
  app.get("/api", signedIn, userRateLimit({ limit: perUser, name: `test-user-${randomUUID()}` }), (req, res) =>
    res.json({ ok: true })
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = (path, token) =>
    fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }).then(res => res.status);
  return { server, hit };
};

describe("http: rate limits fit a school office behind one IP (AUD-008)", () => {
  it("counts signed-in requests per user, not per IP: thirty colleagues on one address are not throttled", async () => {
    const { server, hit } = await limitedApp({ anonymous: 20, perUser: 40 });
    try {
      /* Thirty users, one IP, each loading three pages (12 calls each), more than the per-IP limit */
      const users = Array.from({ length: 30 }, () => tokenFor(randomUUID(), "TEACHER"));
      const statuses = [];
      for (let call = 0; call < 36; call++) {
        statuses.push(...(await Promise.all(users.map(token => hit("/api", token)))));
      }
      assert.ok(
        statuses.every(status => status === 200),
        `got ${statuses.filter(s => s !== 200).length} refusals`
      );
      /* One person over their own limit is refused */
      const busy = users[0];
      const more = [];
      for (let call = 0; call < 6; call++) more.push(await hit("/api", busy));
      assert.ok(more.includes(429));
      /* ... and nobody else is */
      assert.equal(await hit("/api", users[1]), 200);
    } finally {
      server.close();
    }
  });

  it("limits requests without a valid token per IP, and never the health check", async () => {
    const { server, hit } = await limitedApp({ anonymous: 20, perUser: 40 });
    try {
      const anonymous = [];
      for (let call = 0; call < 25; call++) anonymous.push(await hit("/public"));
      assert.equal(anonymous.filter(s => s === 429).length, 5);
      /* A forged token is not a way around the per-IP limit */
      assert.equal(await hit("/public", "forged.token.value"), 429);
      for (let call = 0; call < 30; call++) assert.equal(await hit("/health"), 200);
    } finally {
      server.close();
    }
  });

  it("the API's probes and metrics are mounted before every limiter", async () => {
    for (const path of ["/health", "/ready"]) {
      const res = await request("GET", path, { as: null });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("ratelimit"), null, `${path} is not rate-limited`);
    }
    const metrics = await request("GET", "/metrics", { as: "test-metrics-token" });
    assert.equal(metrics.headers.get("ratelimit"), null);
    /* Signed-in API calls carry the per-user limit's headers */
    const api = await request("GET", "/api/v1/me/notifications/unread-count");
    assert.match(api.headers.get("ratelimit-policy") ?? "", /100000/);
    assert.equal(h.tenant.id.length, 36);
  });
});
