/* The demo seeder's HTTP client (B3): access tokens last 15 minutes and a seed on a slow
   database runs longer, so a request answered 401 signs that account in again and is sent
   once more, instead of leaving a half-built school.

     node --test test/unit/scripts/demo-seed-client.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import { httpClient } from "../../../scripts/lib/demo-school/seed.js";

describe("demo seeder HTTP client", () => {
  let server;
  let baseUrl;
  const seen = [];
  const valid = "fresh-token";
  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        seen.push({ url: req.url, auth: req.headers.authorization, body });
        const ok = req.headers.authorization === `Bearer ${valid}`;
        res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
        res.end(JSON.stringify(ok ? { data: { echoed: body } } : { message: "Your session has expired" }));
      });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  it("signs in again on 401 and resends the request once, keeping the new token", async () => {
    const logins = [];
    const api = httpClient(baseUrl, async email => {
      logins.push(email);
      return { accessToken: valid };
    });
    const who = { email: "admin@demo.example", token: "expired-token" };
    const res = await api(who).post("/academics/attendance", { a: 1 });
    assert.deepEqual(res.data, { echoed: JSON.stringify({ a: 1 }) });
    assert.deepEqual(logins, ["admin@demo.example"]);
    assert.equal(who.token, "fresh-token");
    assert.deepEqual(
      seen.slice(-2).map(s => s.auth),
      ["Bearer expired-token", "Bearer fresh-token"]
    );
    await api(who).get("/me");
    assert.equal(logins.length, 1, "no new sign-in while the token works");
  });

  it("gives up with the server's message when the new token is refused too", async () => {
    const api = httpClient(baseUrl, async () => ({ accessToken: "still-wrong" }));
    await assert.rejects(
      api({ email: "x@demo.example", token: "old" }).get("/me"),
      /GET \/me -> 401: Your session has expired/
    );
  });

  it("does not retry a signed-out request", async () => {
    let logins = 0;
    const api = httpClient(baseUrl, async () => {
      logins++;
      return { accessToken: valid };
    });
    await assert.rejects(api(null).get("/me"), /401/);
    assert.equal(logins, 0);
  });
});
