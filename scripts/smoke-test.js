/* Post-deploy smoke test (staging, then production, after every release and rollback).

     node scripts/smoke-test.js https://school.example.in [--version <git sha>]
     SMOKE_EMAIL=… SMOKE_PASSWORD=… node scripts/smoke-test.js https://staging.school.example.in

   Checks: /health and /ready answer 200, the API documentation is served, the web app's
   page comes back with its security headers (Content-Security-Policy with
   frame-ancestors 'none', nosniff) and HSTS on https, a deep link returns the app (SPA
   fallback), and, with SMOKE_EMAIL/SMOKE_PASSWORD (a synthetic account in a canary school,
   never a real person's), a sign-in and GET /api/v1/me. --version compares the web app's
   build stamp (/version.json). Exits 1 on the first group that fails; prints every check. */
import { parseArgs } from "node:util";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { version: { type: "string" }, "api-only": { type: "boolean", default: false } }
});
const base = positionals[0]?.replace(/\/$/, "");
if (!base) {
  console.error("Usage: node scripts/smoke-test.js <base url> [--version <sha>] [--api-only]");
  process.exit(1);
}

let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
};
const fetchWith = (path, options = {}) =>
  fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(15_000), ...options });

const health = await fetchWith("/health").catch(error => ({ status: 0, error }));
check("GET /health", health.status === 200, health.error?.message ?? `${health.status}`);
const ready = await fetchWith("/ready").catch(error => ({ status: 0, error }));
check("GET /ready (databases answer)", ready.status === 200, ready.error?.message ?? `${ready.status}`);
const docs = await fetchWith("/api/v1/openapi.json").catch(error => ({ status: 0, error }));
check("GET /api/v1/openapi.json", docs.status === 200, `${docs.status ?? docs.error?.message}`);

if (!args["api-only"]) {
  const page = await fetchWith("/").catch(error => ({ status: 0, error, headers: new Headers() }));
  const csp = page.headers.get("content-security-policy") ?? "";
  check("GET / (web app)", page.status === 200, `${page.status}`);
  check("Content-Security-Policy with frame-ancestors 'none'", /frame-ancestors 'none'/.test(csp));
  check("X-Content-Type-Options: nosniff", page.headers.get("x-content-type-options") === "nosniff");
  check("index.html is not cached", /no-cache|no-store/.test(page.headers.get("cache-control") ?? ""));
  if (base.startsWith("https://"))
    check("HSTS", /max-age=\d+/.test(page.headers.get("strict-transport-security") ?? ""));
  const deep = await fetchWith("/academics/classes").catch(() => ({ status: 0 }));
  check("deep link returns the app (SPA fallback)", deep.status === 200, `${deep.status}`);
  if (args.version) {
    const stamp = await fetchWith("/version.json")
      .then(res => res.json())
      .catch(() => ({}));
    check("web app build stamp", stamp.version === args.version, `${stamp.version ?? "none"}`);
  }
}

if (process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD) {
  const login = await fetchWith("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD })
  }).catch(error => ({ status: 0, error }));
  const session = login.status === 200 || login.status === 201 ? await login.json() : null;
  check("sign-in (synthetic account)", Boolean(session?.data?.accessToken), `${login.status}`);
  if (session?.data?.accessToken) {
    const me = await fetchWith("/api/v1/me", { headers: { authorization: `Bearer ${session.data.accessToken}` } });
    check("GET /api/v1/me", me.status === 200, `${me.status}`);
  }
} else {
  console.log("skip sign-in (set SMOKE_EMAIL and SMOKE_PASSWORD for a synthetic canary account)");
}

console.log(failed ? `SMOKE TEST FAILED: ${failed} check(s)` : "Smoke test passed");
process.exit(failed ? 1 : 0);
