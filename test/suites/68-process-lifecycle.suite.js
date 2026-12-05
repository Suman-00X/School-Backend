import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { describe, it } from "node:test";
import { get, h } from "../helpers/harness.js";

/* AUD-026: the real API process (src/server.js, on the test databases) shuts down without
   dropping a request it has started: a write whose body is still arriving when SIGTERM comes
   is finished and committed, new connections are no longer accepted, and the process exits 0.
   Covered elsewhere and not repeated here: /ready answers 503 while draining and the process
   exits 0 (45-http), the worker's probes and SIGTERM (43-jobs-bullmq), the worker refusing to
   start without Redis (42-jobs-outbox), unsafe production settings refused at start-up
   (46-config), pool exhaustion and killed connections (41-database-resilience). */

const ROOT = path.resolve(import.meta.dirname, "../..");
const freePort = () =>
  new Promise(resolve => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe("process: the API finishes a request in flight when it is stopped (AUD-026)", () => {
  it("a write still uploading at SIGTERM is completed and committed, new connections are refused, exit 0", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, ["src/server.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        LOG_LEVEL: "info",
        SHUTDOWN_READINESS_DELAY_MS: "300",
        SHUTDOWN_TIMEOUT_MS: "8000",
        /* As in production: kept above the load balancer's idle timeout */
        HTTP_KEEP_ALIVE_TIMEOUT_MS: "65000"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", chunk => (output += chunk));
    child.stderr.on("data", chunk => (output += chunk));
    const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
    const base = `http://127.0.0.1:${port}`;
    try {
      const until = Date.now() + 30_000;
      let ready = false;
      while (!ready && Date.now() < until) {
        ready = await fetch(`${base}/ready`).then(
          res => res.status === 200,
          () => false
        );
        if (!ready) await sleep(100);
      }
      assert.ok(ready, `the API became ready: ${output.slice(-500)}`);

      /* A fee head created by a client on a slow link: half the body now, the rest later. The
         connection is kept open afterwards, as a load balancer keeps its upstream connections. */
      const balancer = new http.Agent({ keepAlive: true, timeout: 120_000 });
      const code = `DRAIN${Date.now() % 100000}`;
      const body = Buffer.from(JSON.stringify({ name: "Created while stopping", code }));
      let finish;
      const response = new Promise((resolve, reject) => {
        const req = http.request(
          `${base}/api/v1/finance/fee-heads`,
          {
            method: "POST",
            agent: balancer,
            headers: {
              authorization: `Bearer ${h.tokens.admin}`,
              "content-type": "application/json",
              "content-length": body.length
            }
          },
          res => {
            const chunks = [];
            res.on("data", chunk => chunks.push(chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode,
                connection: res.headers.connection,
                body: JSON.parse(Buffer.concat(chunks))
              })
            );
          }
        );
        req.on("error", reject);
        req.write(body.subarray(0, 10));
        finish = () => req.end(body.subarray(10));
      });
      await sleep(200);

      child.kill("SIGTERM");
      await sleep(800); /* past the readiness delay: the listener is closed now */
      const refused = await fetch(`${base}/health`).then(
        () => false,
        () => true
      );
      assert.ok(refused, "no new connection is accepted while draining");
      assert.equal(child.exitCode, null, "still running: a request is in flight");

      finish();
      const answer = await response;
      const answeredAt = Date.now();
      assert.equal(answer.status, 201, JSON.stringify(answer.body));
      assert.equal(answer.body.data.code, code);
      assert.equal(await exited, 0, output.slice(-1000));
      assert.ok(
        Date.now() - answeredAt < 3000,
        "the drained connection is closed after its answer instead of idling until the keep-alive timeout"
      );
      assert.equal(answer.connection, "close", "the client is told the connection closes");
      assert.match(output, /Shutdown complete/);

      /* Committed: the running test API sees it */
      const heads = (await get(`/api/v1/finance/fee-heads?limit=100`)).data;
      assert.ok(heads.some(head => head.code === code));
      balancer.destroy();
    } finally {
      child.kill("SIGKILL");
    }
  });
});
