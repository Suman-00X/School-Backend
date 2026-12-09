/* What logs may hold (logging/redact.js, AUD-040), asynchronous access-log files flushed at
   exit (logging/accessLog.js, AUD-156), JSON bodies without secret columns (http/json.js),
   how signed downloads are served (storage/disposition.js, AUD-130) and deprecated routes
   (http/deprecation.js, AUD-172).

     node --test test/unit/common/http-logging.test.js */
import "./offline-env.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Writable } from "node:stream";
import pino from "pino";
import { errSerializer, safePath, withoutParams, withoutQuery } from "../../../src/common/logging/redact.js";
import { toJson } from "../../../src/common/http/json.js";
import { dispositionFor, plainType, schoolOfKey } from "../../../src/common/storage/disposition.js";
import { deprecated } from "../../../src/common/http/deprecation.js";
import { createRouter } from "../../../src/common/http/router.js";
import { buildOpenApi } from "../../../src/common/openapi/openapi.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");

/* A failed query as Drizzle reports it: the values in the message and in `params` */
const failedQuery = () => {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint "users_email"'), {
    code: "23505",
    detail: "Key (tenant_id, email)=(9f0c, asha@example.in) already exists."
  });
  return Object.assign(
    new Error('Failed query: insert into "users" ("email", "name") values ($1, $2)\nparams: asha@example.in,Asha'),
    { query: 'insert into "users" ("email", "name") values ($1, $2)', params: ["asha@example.in", "Asha"], cause }
  );
};

describe("log redaction (AUD-040)", () => {
  it("paths lose their query string and signed-download tokens", () => {
    assert.equal(safePath("/api/v1/users/students?search=Asha&email=a@b.in"), "/api/v1/users/students");
    assert.equal(safePath("/files/signed/eyJrZXkiOi.abc123?token=x"), "/files/signed/[redacted]");
    assert.equal(safePath("/api/v1/x#frag"), "/api/v1/x");
    assert.equal(safePath(undefined), "");
    assert.equal(withoutQuery("https://app.example/set-password?token=abc"), "https://app.example/set-password");
  });

  it("a failed query keeps its shape, never its values", () => {
    assert.equal(
      withoutParams("Failed query: select 1\nparams: Asha,9876543210"),
      "Failed query: select 1\nparams: [removed]"
    );
    const out = errSerializer(failedQuery());
    const text = JSON.stringify(out);
    assert.ok(!text.includes("asha@example.in"), text);
    assert.ok(!text.includes('"Asha"'), text);
    assert.equal(out.params, "[removed]");
    assert.match(out.query, /values \(\$1, \$2\)/);
    assert.match(out.message, /^Failed query: insert into "users"/);
    assert.match(out.stack, /params: \[removed\]/);
    assert.match(out.stack, /\n\s+at /, "the stack frames stay");
  });

  it("the application logger writes errors through the redacting serializer", async () => {
    const lines = [];
    const sink = new Writable({
      write(chunk, encoding, done) {
        lines.push(JSON.parse(chunk.toString()));
        done();
      }
    });
    const { errSerializer: serializer } = await import("../../../src/common/logging/redact.js");
    const log = pino({ serializers: { err: serializer } }, sink);
    log.error({ err: failedQuery() }, "Unhandled error");
    assert.equal(lines.length, 1);
    assert.ok(!JSON.stringify(lines[0]).includes("asha@example.in"));
    /* logger.js and the request logger use the same serializer */
    const source = file => fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.match(source("src/common/logging/logger.js"), /serializers: \{ err: errSerializer \}/);
    assert.match(source("src/common/logging/requestLogger.middleware.js"), /url: safePath\(req\.url\)/);
    assert.match(source("src/common/logging/requestLogger.middleware.js"), /err: errSerializer/);
  });
});

describe("access log written asynchronously (AUD-156)", () => {
  it("queues lines and writes them all when the process exits", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "school-access-async-"));
    try {
      const script = `
        import pino from "pino";
        import { dailyFiles } from ${JSON.stringify(path.join(ROOT, "src/common/logging/accessLog.js"))};
        const log = pino({ base: null }, dailyFiles({ dir: ${JSON.stringify(dir)}, retentionDays: 0 }));
        for (let i = 0; i < 2000; i++) log.info({ i });
        process.exit(0);`;
      execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: ROOT,
        env: { ...process.env, ACCESS_LOG: "off" }
      });
      const [file] = fs.readdirSync(dir);
      const lines = fs.readFileSync(path.join(dir, file), "utf8").trim().split("\n");
      assert.equal(lines.length, 2000, "nothing queued is lost at exit");
      assert.equal(JSON.parse(lines.at(-1)).i, 1999);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("JSON bodies (http/json.js)", () => {
  it("drops secret columns wherever they are, and leaves other bodies as JSON.stringify writes them", () => {
    const body = {
      data: { id: "u1", passwordHash: "$argon2", sessions: [{ refreshHash: "x", note: '"tokenHash":' }] }
    };
    assert.deepEqual(JSON.parse(toJson(body)), { data: { id: "u1", sessions: [{ note: '"tokenHash":' }] } });
    const plain = { data: [{ name: "Asha", note: 'says "passwordHash": no' }] };
    assert.equal(toJson(plain), JSON.stringify(plain));
    assert.equal(toJson(undefined), undefined);
  });
});

describe("signed downloads (AUD-130, AUD-168)", () => {
  it("serves an attachment unless it is a PDF or image without a file name", () => {
    assert.deepEqual(dispositionFor({ contentType: "image/png" }), {
      contentType: "image/png",
      disposition: "inline",
      inline: true
    });
    assert.equal(dispositionFor({ contentType: "application/pdf" }).disposition, "inline");
    assert.equal(dispositionFor({ contentType: "text/html" }).disposition, "attachment");
    assert.equal(dispositionFor({ contentType: "image/svg+xml" }).disposition, "attachment");
    assert.equal(
      dispositionFor({ contentType: "application/pdf", fileName: "Report card.pdf" }).disposition,
      'attachment; filename="Report%20card.pdf"'
    );
    assert.equal(dispositionFor({}).contentType, "application/octet-stream");
  });

  it("keeps only a plain media type", () => {
    assert.equal(plainType("Image/PNG; charset=binary"), "image/png");
    assert.equal(plainType("text/html\r\nX-Injected: 1"), "application/octet-stream");
    assert.equal(plainType(""), "application/octet-stream");
  });

  it("finds the school from the storage key", () => {
    assert.equal(
      schoolOfKey("9F0C5C1E-8D2B-4C4B-9C3A-2B1D4E5F6A7B/student/s1/x.pdf"),
      "9f0c5c1e-8d2b-4c4b-9c3a-2b1d4e5f6a7b"
    );
    assert.equal(schoolOfKey("platform-exports/abc.tar.gz"), null);
    assert.equal(schoolOfKey(undefined), null);
  });
});

describe("deprecated routes (AUD-172)", () => {
  it("sends Deprecation, Sunset and Link, and marks the operation deprecated", () => {
    const mark = deprecated({ since: "2027-01-15", sunset: "2027-07-15", replacement: "/api/v1/new" });
    const headers = {};
    const res = {
      setHeader: (key, value) => (headers[key] = value),
      append: (key, value) => (headers[key] = value)
    };
    let called = false;
    mark({}, res, () => (called = true));
    assert.ok(called);
    assert.equal(headers.Deprecation, `@${Date.UTC(2027, 0, 15) / 1000}`);
    assert.equal(headers.Sunset, "Thu, 15 Jul 2027 00:00:00 GMT");
    assert.equal(headers.Link, '</api/v1/new>; rel="successor-version"');

    const router = createRouter();
    router.get("/old", mark, (req, res) => res.json({}));
    router.get("/current", (req, res) => res.json({}));
    const doc = buildOpenApi(router, { basePath: "/api/v1", title: "t", version: "1" });
    assert.equal(doc.paths["/api/v1/old"].get.deprecated, true);
    assert.match(doc.paths["/api/v1/old"].get.description, /Deprecated since 2027-01-15/);
    assert.equal(doc.paths["/api/v1/current"].get.deprecated, undefined);
  });

  it("refuses dates that are not calendar days, and a sunset before the deprecation", () => {
    assert.throws(() => deprecated({ since: "next week" }), /since must be a date/);
    assert.throws(() => deprecated({ since: "2027-02-01", sunset: "2027-01-01" }), /sunset must come after/);
  });
});
