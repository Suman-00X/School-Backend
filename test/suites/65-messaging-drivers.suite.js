import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { startFakeHttp, startFakeSmtp } from "../helpers/fake-services.js";

/* AUD-026: the production e-mail (SMTP) and SMS (HTTP) drivers, configured from the
   environment as in production, in a process of their own (the test process uses the memory
   drivers), against a local SMTP server and a local SMS endpoint. */

const ROOT = path.resolve(import.meta.dirname, "../..");
const t = {};

/* Run `code` (an ES module body) with the messaging modules loaded and `env` set */
const runWith = (env, code) =>
  new Promise(resolve => {
    const script = `
      const { email } = await import(${JSON.stringify(path.join(ROOT, "src/common/messaging/email.js"))});
      const { sms } = await import(${JSON.stringify(path.join(ROOT, "src/common/messaging/sms.js"))});
      try { ${code}; console.log("RESULT ok"); }
      catch (error) { console.log("RESULT error " + JSON.stringify({ message: error.message, skip: !!error.skipDelivery })); }
      process.exit(0);`;
    execFile(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: os.tmpdir(),
        timeout: 20_000,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
          DATABASE_URL: "postgres://x@127.0.0.1:1/x",
          MONGO_URI: "mongodb://127.0.0.1:1/x",
          JWT_SECRET: "messaging-test",
          ...env
        }
      },
      (error, stdout, stderr) => {
        const line = stdout.split("\n").find(l => l.startsWith("RESULT ")) ?? `RESULT none ${stderr.slice(0, 500)}`;
        resolve(line.slice(7));
      }
    );
  });

describe("messaging: the SMTP e-mail driver against a local SMTP server (AUD-026)", () => {
  before(async () => {
    t.smtp = await startFakeSmtp();
  });
  after(() => t.smtp.close());

  it("delivers the message with the envelope and headers the school configured", async () => {
    const result = await runWith(
      { EMAIL_DRIVER: "smtp", SMTP_URL: t.smtp.url, EMAIL_FROM: "Sunrise School <office@school.example>" },
      `await email.send({
        to: "parent@family.example",
        subject: "Fee reminder: Term 2",
        text: "The Term 2 fee of ₹12,350 is due on 15 January.",
        html: "<p>The Term 2 fee of <b>₹12,350</b> is due on 15 January.</p>"
      })`
    );
    assert.equal(result, "ok");
    assert.equal(t.smtp.messages.length, 1);
    const [message] = t.smtp.messages;
    assert.equal(message.from, "office@school.example");
    assert.deepEqual(message.to, ["parent@family.example"]);
    assert.match(message.raw, /^From: Sunrise School <office@school\.example>$/m);
    assert.match(message.raw, /^To: parent@family\.example$/m);
    assert.match(message.raw, /^Subject: Fee reminder: Term 2$/m);
    assert.match(message.raw, /^Message-ID: <.+>$/im);
    assert.match(message.raw, /^Date: .+$/m);
    assert.match(message.raw, /multipart\/alternative/, "text and HTML parts");
    assert.match(message.raw, /text\/html/);
  });

  it("reports a server that cannot be reached instead of losing the message silently", async () => {
    const result = await runWith(
      { EMAIL_DRIVER: "smtp", SMTP_URL: "smtp://127.0.0.1:1" },
      `await email.send({ to: "a@b.example", subject: "x", text: "y" })`
    );
    assert.match(result, /^error .*ECONNREFUSED|^error .*connect/);
  });

  it("refuses to start without SMTP_URL", async () => {
    const result = await runWith(
      { EMAIL_DRIVER: "smtp" },
      `await email.send({ to: "a@b.example", subject: "x", text: "y" })`
    );
    assert.match(result, /EMAIL_DRIVER=smtp requires SMTP_URL/);
  });
});

describe("messaging: the HTTP SMS driver against a local SMS endpoint (AUD-026)", () => {
  before(async () => {
    t.status = 200;
    t.sms = await startFakeHttp(() => ({ status: t.status, body: { ok: t.status < 300 } }));
  });
  after(() => t.sms.close());

  const env = () => ({ SMS_DRIVER: "http", SMS_HTTP_URL: `${t.sms.url}/send`, SMS_API_KEY: "sms-key-123" });

  /* Every SMS is a registered DLT template (AUD-033): the dispatcher hands the driver the
     header, entity id, template id, the exact text and its variables */
  const dltMessage = text =>
    JSON.stringify({
      to: "+919886000001",
      text,
      senderId: "SUNRSE",
      entityId: "1101100000000000001",
      dltTemplateId: "1107100000000000042",
      variables: [{ name: "student", value: "Riya" }],
      templateKey: "ATTENDANCE_ABSENT"
    });

  it("posts the template's text, ids and variables with the API key", async () => {
    const result = await runWith(env(), `await sms.send(${dltMessage("Riya was absent today.")})`);
    assert.equal(result, "ok");
    const [request] = t.sms.requests;
    assert.equal(request.method, "POST");
    assert.equal(request.path, "/send");
    assert.equal(request.headers.authorization, "Bearer sms-key-123");
    assert.match(request.headers["content-type"], /application\/json/);
    assert.deepEqual(request.body, {
      to: "+919886000001",
      text: "Riya was absent today.",
      senderId: "SUNRSE",
      entityId: "1101100000000000001",
      templateId: "1107100000000000042",
      providerTemplateId: null,
      variables: { student: "Riya" }
    });
  });

  it("fails the delivery when the provider answers an error (so it is retried and recorded)", async () => {
    t.status = 503;
    const result = await runWith(env(), `await sms.send(${dltMessage("x")})`);
    t.status = 200;
    assert.match(result, /SMS gateway responded 503/);
  });

  it("refuses to send without SMS_HTTP_URL", async () => {
    const result = await runWith({ SMS_DRIVER: "http", SMS_API_KEY: "k" }, `await sms.send(${dltMessage("x")})`);
    assert.match(result, /SMS_DRIVER=http requires SMS_HTTP_URL/);
  });

  it("SMS_DRIVER=off skips the delivery and says so", async () => {
    const result = await runWith({ SMS_DRIVER: "off" }, `await sms.send({ to: "+919886000001", text: "x" })`);
    assert.match(result, /"skip":true/);
  });
});
