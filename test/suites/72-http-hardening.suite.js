import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import express from "express";
import env from "../../src/common/config/env.config.js";
import { errorHandler } from "../../src/common/http/errorHandler.middleware.js";
import { securityHeaders } from "../../src/common/http/security.js";
import { uploadFile } from "../../src/common/http/upload.middleware.js";
import { h, request } from "../helpers/harness.js";

/* Regression tests for the HTTP hardening (AUD-094): security headers on every kind of
   response, the CORS policy production runs with, upload and body size limits, file type
   rules, and errors that never show internals. Rate limits and access control have their own
   suites (45-http, 44-shared-state, 21-access, 60-63). Runs on the harness's fresh schools. */

const API = "/api/v1/academics/academic-years";

/* The headers helmet sets that a browser relies on; Cache-Control and compression are left
   to their own tests */
const assertSecurityHeaders = (res, what) => {
  const header = name => res.headers.get(name);
  assert.equal(header("x-content-type-options"), "nosniff", `${what}: nosniff`);
  assert.match(header("x-frame-options") ?? "", /^(DENY|SAMEORIGIN)$/, `${what}: framing refused`);
  const hsts = /max-age=(\d+)/.exec(header("strict-transport-security") ?? "");
  assert.ok(hsts && Number(hsts[1]) >= 180 * 86_400, `${what}: HSTS for at least 180 days`);
  assert.match(header("strict-transport-security"), /includeSubDomains/, `${what}: HSTS covers subdomains`);
  const csp = header("content-security-policy") ?? "";
  for (const directive of ["default-src 'self'", "object-src 'none'", "frame-ancestors", "base-uri 'self'"])
    assert.ok(csp.includes(directive), `${what}: CSP has ${directive}: ${csp}`);
  assert.match(header("referrer-policy") ?? "", /no-referrer|strict-origin/, `${what}: referrer policy`);
  assert.equal(header("cross-origin-opener-policy"), "same-origin", `${what}: opener policy`);
  assert.equal(header("x-powered-by"), null, `${what}: no framework banner`);
};

/* A small app with the real middleware, for settings the harness's app does not run with */
const servers = [];
const serve = async app => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
};
after(() => Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))));

/* Runs `fn` with config values swapped in (the config is read once, at start-up) */
const withConfig = async (values, fn) => {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, env[key]]));
  Object.assign(env, values);
  try {
    return await fn();
  } finally {
    Object.assign(env, saved);
  }
};

const form = (bytes, type, name = "file.bin") => {
  const data = new FormData();
  data.append("file", new Blob([bytes], { type }), name);
  return data;
};

describe("http hardening: security headers", () => {
  it("sends them on probes, API answers, errors and unknown routes", async () => {
    assertSecurityHeaders(await request("GET", "/health", { as: null }), "/health");
    assertSecurityHeaders(await request("GET", API), "an API answer");
    const unauthenticated = await request("GET", API, { as: null });
    assert.equal(unauthenticated.status, 401);
    assertSecurityHeaders(unauthenticated, "a 401");
    const unknown = await request("GET", "/api/v1/no-such-route");
    assert.equal(unknown.status, 404);
    assertSecurityHeaders(unknown, "a 404");
    const badJson = await request("POST", API, { raw: "{not json" });
    assert.equal(badJson.status, 400);
    assertSecurityHeaders(badJson, "a 400");
  });
});

describe("http hardening: CORS", () => {
  const corsApp = () => {
    const app = express();
    app.use(securityHeaders());
    app.get("/x", (req, res) => res.json({ ok: true }));
    return serve(app);
  };
  const preflight = (base, origin) =>
    fetch(`${base}/x`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization" }
    });

  it("production with ALLOWED_ORIGINS: only those origins, with credentials", async () => {
    const base = await withConfig({ isProduction: true, allowedOrigins: ["https://app.school.example"] }, corsApp);

    const allowed = await fetch(`${base}/x`, { headers: { origin: "https://app.school.example" } });
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.school.example");
    assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
    assert.match(allowed.headers.get("access-control-expose-headers"), /Retry-After/);
    assert.match(allowed.headers.get("vary") ?? "", /Origin/i, "caches keep answers per origin");

    for (const origin of ["https://evil.example", "https://app.school.example.evil.example", "null"]) {
      const other = await fetch(`${base}/x`, { headers: { origin } });
      assert.equal(other.headers.get("access-control-allow-origin"), null, origin);
      const pre = await preflight(base, origin);
      assert.equal(pre.headers.get("access-control-allow-origin"), null, `preflight from ${origin}`);
    }
    const pre = await preflight(base, "https://app.school.example");
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "https://app.school.example");
  });

  it("production without ALLOWED_ORIGINS: no cross-origin access at all", async () => {
    const base = await withConfig({ isProduction: true, allowedOrigins: [] }, corsApp);
    const res = await fetch(`${base}/x`, { headers: { origin: "https://app.school.example" } });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-credentials"), null);
  });

  it("development without ALLOWED_ORIGINS: any origin, never with credentials", async () => {
    const res = await request("GET", "/health", { as: null, headers: { origin: "http://localhost:5174" } });
    assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5174");
    assert.equal(res.headers.get("access-control-allow-credentials"), null);
  });
});

describe("http hardening: request size and file rules", () => {
  it("refuses a JSON body over 1 MB with 413", async () => {
    const res = await request("POST", API, { raw: JSON.stringify({ description: "x".repeat(1024 * 1024 + 10) }) });
    assert.equal(res.status, 413);
    assert.equal(res.body.success, false);
  });

  it("refuses a school logo over 2 MB, and files that are not images", async () => {
    const tooBig = await request("PUT", "/api/v1/administration/settings/logo", {
      form: form(Buffer.alloc(2 * 1024 * 1024 + 1), "image/png", "logo.png")
    });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.body.message, "File is too large. The limit is 2 MB");

    const notImage = await request("PUT", "/api/v1/administration/settings/logo", {
      form: form(Buffer.from("<svg onload=alert(1)>"), "image/svg+xml", "logo.svg")
    });
    assert.equal(notImage.status, 400);
    assert.match(notImage.body.message, /^File type image\/svg\+xml is not allowed/);

    const none = await request("PUT", "/api/v1/administration/settings/logo", { form: new FormData() });
    assert.equal(none.status, 400);
    assert.equal(none.body.message, 'A file is required in the "file" form field');
  });

  it("refuses a document over MAX_UPLOAD_BYTES (10 MB by default), before reading the rest", async () => {
    assert.equal(env.storage.maxUploadBytes, 10 * 1024 * 1024);
    const data = form(Buffer.alloc(env.storage.maxUploadBytes + 1), "application/pdf", "big.pdf");
    data.append("ownerType", "STUDENT");
    data.append("ownerId", crypto.randomUUID());
    const res = await request("POST", "/api/v1/files", { form: data });
    assert.equal(res.status, 413);
    assert.equal(res.body.message, "File is too large. The limit is 10 MB");
  });

  it("takes one file per request", async () => {
    const app = express();
    app.post("/upload", uploadFile("file", { maxBytes: 1024 }), (req, res) => res.json({ size: req.file.size }));
    app.use(errorHandler);
    const base = await serve(app);
    const two = form(Buffer.from("a"), "text/plain");
    two.append("file", new Blob([Buffer.from("b")], { type: "text/plain" }), "second.txt");
    const res = await fetch(`${base}/upload`, { method: "POST", body: two });
    assert.equal(res.status, 400);
    const ok = await fetch(`${base}/upload`, { method: "POST", body: form(Buffer.from("abc"), "text/plain") });
    assert.deepEqual(await ok.json(), { size: 3 });
  });
});

describe("http hardening: errors never show internals", () => {
  it("answers an unexpected error with a generic message and the request id only", async () => {
    const app = express();
    app.use((req, res, next) => {
      req.id = "req-internal-1";
      next();
    });
    app.get("/boom", () => {
      throw Object.assign(new Error('relation "secret_table" does not exist at /srv/app/src/x.js:12'), {
        detail: "Key (email)=(someone@example.com) already exists",
        where: "PL/pgSQL function f()"
      });
    });
    app.get("/async", async () => {
      await Promise.resolve();
      throw new TypeError("Cannot read properties of undefined (reading 'passwordHash')");
    });
    app.use(errorHandler);
    const base = await serve(app);

    for (const path of ["/boom", "/async"]) {
      const res = await fetch(base + path);
      assert.equal(res.status, 500);
      const text = await res.text();
      const body = JSON.parse(text);
      assert.equal(body.success, false);
      assert.equal(body.error.code, "INTERNAL_ERROR");
      assert.equal(body.error.requestId, "req-internal-1");
      assert.deepEqual(Object.keys(body.error).sort(), ["code", "requestId"]);
      assert.doesNotMatch(text, /secret_table|\/srv\/app|someone@example|PL\/pgSQL|passwordHash|TypeError|at \w+ \(/);
    }
  });

  it("maps database errors to plain messages without the values or SQL", async () => {
    const app = express();
    app.get("/dup", () => {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), {
        code: "23505",
        constraint: "users_email_unique",
        detail: "Key (email)=(private@example.com) already exists.",
        table: "users"
      });
    });
    app.get("/format", () => {
      throw Object.assign(new Error('invalid input syntax for type uuid: "drop table"'), { code: "22P02" });
    });
    app.use(errorHandler);
    const base = await serve(app);

    const dup = await fetch(`${base}/dup`);
    assert.equal(dup.status, 409);
    assert.doesNotMatch(await dup.text(), /duplicate key|users_email_unique|private@example\.com/);
    const format = await fetch(`${base}/format`);
    assert.equal(format.status, 400);
    const text = await format.text();
    assert.equal(JSON.parse(text).message, "One or more values have an invalid format");
    assert.doesNotMatch(text, /drop table|uuid/);
  });

  it("an API error answer carries no stack, even in this test environment", async () => {
    const res = await request("GET", `${API}/not-a-uuid`);
    assert.equal(res.status, 400);
    assert.doesNotMatch(res.buffer.toString(), /\bat \S+ \(|node_modules|src\/(common|modules)\//);
    assert.ok(h.base);
  });
});
