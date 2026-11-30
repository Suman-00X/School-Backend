import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { h } from "../helpers/harness.js";

/* Operations: HTTP server timing behind a proxy (AUD-075) */
describe("operations: HTTP server timeouts", () => {
  it("keeps idle connections longer than a load balancer does, and tells the client", async () => {
    const { applyServerTimeouts } = await import("../../src/common/http/serverTimeouts.js");
    const { default: app } = await import("../../src/app.js");
    const server = app.listen(0, "127.0.0.1");
    try {
      const applied = applyServerTimeouts(server);
      assert.deepEqual(applied, { keepAliveTimeoutMs: 65_000, headersTimeoutMs: 66_000, requestTimeoutMs: 120_000 });
      assert.equal(server.keepAliveTimeout, 65_000);
      assert.ok(server.headersTimeout > server.keepAliveTimeout);
      await new Promise(resolve => server.once("listening", resolve));
      const headers = await new Promise((resolve, reject) => {
        http
          .get(
            {
              host: "127.0.0.1",
              port: server.address().port,
              path: "/health",
              agent: new http.Agent({ keepAlive: true })
            },
            res => {
              res.resume();
              resolve(res.headers);
            }
          )
          .on("error", reject);
      });
      /* Node's default (5 s) made balancers with a 60 s idle timeout hit closed sockets */
      assert.match(headers["keep-alive"], /timeout=65/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it("keeps the headers timeout above the keep-alive timeout whatever is configured", async () => {
    const { applyServerTimeouts } = await import("../../src/common/http/serverTimeouts.js");
    const fake = {};
    const applied = applyServerTimeouts(fake, {
      keepAliveTimeoutMs: 90_000,
      headersTimeoutMs: 10_000,
      requestTimeoutMs: 300_000
    });
    assert.equal(applied.headersTimeoutMs, 91_000);
    assert.equal(fake.requestTimeout, 300_000);
    assert.ok(h.base, "the harness API is up");
  });
});
