import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { h, world, request, get, post, patch, settleJobs } from "../helpers/harness.js";

/* Messaging (AUD-033): DLT-registered SMS templates, the school's own sender, WhatsApp template
   messages with opt-in and a fallback order, monthly limits, and delivery reports from the
   providers (MSG91, the generic HTTP driver, Meta) verified before they change anything. The
   providers are a local mock server; no real account is used. */

const U = "/api/v1/users";
const M = "/api/v1/communication/messaging";
const MESSAGES = "/api/v1/communication/messages";
const HOOKS = "/api/v1/public/messaging";
const t = {};

/* Loaded once the harness has set the environment */
let env;

/* A provider stand-in: records each request, answers with what the test sets */
const mock = { requests: [], answer: () => ({ status: 200, body: {} }) };
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => (raw += chunk));
  req.on("end", () => {
    const entry = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
    mock.requests.push(entry);
    const { status, body } = mock.answer(entry);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
});

const saved = {};
const setUp = async () => {
  env = (await import("../../src/common/config/env.config.js")).default;
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  mock.base = `http://127.0.0.1:${server.address().port}`;
  saved.sms = structuredClone(env.sms);
  saved.whatsapp = structuredClone(env.whatsapp);
  /* The platform's DLT sender; no platform template is registered for staff messages */
  Object.assign(env.sms, { senderId: "PLATFM", entityId: "1101100000000000001", templates: {} });
};
const tearDown = async () => {
  Object.assign(env.sms, saved.sms);
  Object.assign(env.whatsapp, saved.whatsapp);
  await new Promise(resolve => server.close(resolve));
};

const notificationOf = (userId, title) => h.model("Notification").findOne({ userId, title }).lean();
const deliveries = async (userId, title) =>
  Object.fromEntries((await notificationOf(userId, title)).deliveries.map(d => [d.channel, d]));
const message = (title, channels, userIds = [t.parentUserId]) =>
  request("POST", MESSAGES, { body: { userIds, title, body: `${title}: details in the app.`, channels } });
const sign = (secret, raw) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const hook = (path, body, headers = {}) =>
  request("POST", `${HOOKS}${path}`, { as: null, raw: JSON.stringify(body), headers });

describe("Messaging (AUD-033)", () => {
  before(setUp);
  after(tearDown);

  describe("Messaging: settings and DLT templates (AUD-033)", () => {
    it("a family to message: a parent with a mobile number and WhatsApp opt-in", async () => {
      const res = await post(`${U}/students`, {
        user: { firstName: "Msg", lastName: "Kid", email: "msgkid@test.school", dob: "2020-04-12" },
        parents: [
          {
            user: { firstName: "Msg", lastName: "Parent", email: "msgparent@test.school", phone: "9876541001" },
            relation: "FATHER",
            isPrimaryContact: true
          }
        ],
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id },
        consents: [
          { purpose: "MESSAGES_SMS", status: "GIVEN", givenByParentIndex: 0 },
          { purpose: "MESSAGES_WHATSAPP", status: "GIVEN", givenByParentIndex: 0 }
        ]
      });
      t.student = res.data;
      t.parentUserId = (await get(`${U}/parents/${res.data.parents[0].parentId}`)).data.userId;
    });

    it("lists every template with its fixed text; none registered yet", async () => {
      const templates = (await get(`${M}/templates`)).data;
      const sms = templates.find(x => x.key === "MESSAGE" && x.channel === "SMS");
      assert.equal(sms.body, "{#var#}: You have a new message: {#var#}. Please read it in the school app.");
      assert.deepEqual([sms.registered, sms.source], [false, "PLATFORM"]);
      const wa = templates.find(x => x.key === "MESSAGE" && x.channel === "WHATSAPP");
      assert.match(wa.body, /\{\{1\}\}: You have a new message: \{\{2\}\}/);
      assert.ok(templates.some(x => x.key === "OTP" && x.channel === "SMS"));
      assert.ok(!templates.some(x => x.key === "OTP" && x.channel === "WHATSAPP"));
    });

    it("refuses an SMS whose template is not registered: a staff message at once, an alert by skipping", async () => {
      const refused = await message("Sports day", ["SMS"]);
      assert.equal(refused.status, 422);
      assert.match(refused.body.message, /not registered with a DLT template id/);

      const { notificationService } =
        await import("../../src/modules/communication/notifications/services/notification.service.js");
      const { messages } = await import("../../src/modules/communication/shared/templates/messages.js");
      await h.inSchool(() =>
        notificationService.notify(
          { tenantId: h.tenant.id },
          {
            userIds: [t.parentUserId],
            type: "ATTENDANCE_ABSENT",
            ...messages.attendanceAbsent({ studentName: "Msg Kid", date: "2026-08-03" }),
            data: { studentId: t.student.id },
            channels: ["IN_APP", "SMS"]
          }
        )
      );
      await settleJobs();
      const sent = await h.model("Notification").findOne({ userId: t.parentUserId, type: "ATTENDANCE_ABSENT" }).lean();
      const sms = sent.deliveries.find(d => d.channel === "SMS");
      assert.equal(sms.status, "SKIPPED");
      assert.match(sms.error, /Absent today.*not registered/);
    });

    it("the school's own sender: needs its ids, then its registered templates send with its header", async () => {
      const incomplete = await request("PATCH", `${M}/settings`, { body: { sms: { ownSender: true } } });
      assert.equal(incomplete.status, 422);
      const teacher = await request("PATCH", `${M}/settings`, {
        as: h.tokens.teacher,
        body: { sms: { ownSender: false } }
      });
      assert.equal(teacher.status, 403);

      const settings = await patch(`${M}/settings`, {
        sms: { ownSender: true, senderId: "tstsch", entityId: "1101200000000000002", schoolName: "Test School" }
      });
      assert.deepEqual(
        [settings.data.sms.ownSender, settings.data.sms.senderId, settings.data.sms.effectiveSchoolName],
        [true, "TSTSCH", "Test School"]
      );
      assert.equal((await request("PUT", `${M}/templates/SMS/MESSAGE`, { body: { dltTemplateId: "12" } })).status, 400);
      assert.equal(
        (await request("PUT", `${M}/templates/SMS/MESSAGE`, { body: { whatsappName: "x" } })).status,
        422,
        "SMS takes DLT ids"
      );
      const saved = await call("PUT", `${M}/templates/SMS/MESSAGE`, { dltTemplateId: "1107200000000000010" });
      assert.deepEqual([saved.data.registered, saved.data.source], [true, "SCHOOL"]);

      const before = h.modules.outbox.sms.length;
      assert.equal((await message("Sports day on Friday", ["SMS"])).status, 201);
      await settleJobs();
      const [sms] = h.modules.outbox.sms.slice(before);
      assert.deepEqual(
        [sms.to, sms.senderId, sms.entityId, sms.dltTemplateId, sms.text],
        [
          "+919876541001",
          "TSTSCH",
          "1101200000000000002",
          "1107200000000000010",
          "Test School: You have a new message: Sports day on Friday. Please read it in the school app."
        ]
      );
      const sent = await deliveries(t.parentUserId, "Sports day on Friday");
      assert.deepEqual([sent.SMS.status, sent.SMS.provider], ["QUEUED", "memory"]);
      assert.ok(sent.SMS.providerMessageId);
    });

    it("a development driver never reports SENT", async () => {
      env.sms.driver = "console";
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Console check", body: "x", channels: ["SMS"] });
      await settleJobs();
      const sent = await deliveries(t.parentUserId, "Console check");
      assert.equal(sent.SMS.status, "SKIPPED");
      assert.match(sent.SMS.error, /console/);
      env.sms.driver = "memory";
    });
  });

  describe("Messaging: monthly limits and usage (AUD-033)", () => {
    it("stops at the school's monthly limit, tells the administrators once, and shows the usage", async () => {
      const usage = (await get(`${M}/usage?months=2`)).data;
      assert.equal(usage.months.length, 2);
      assert.equal(usage.limits.SMS, null);
      const used = usage.months[0].channels.SMS;
      assert.ok(used >= 1);
      await h.platformPool.query(
        "INSERT INTO platform_messaging_limits (tenant_id, channel, monthly_cap) VALUES ($1, 'SMS', $2)",
        [h.tenant.id, used + 1]
      );

      await post(MESSAGES, { userIds: [t.parentUserId], title: "Within the limit", body: "x", channels: ["SMS"] });
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Over the limit", body: "x", channels: ["SMS"] });
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Still over", body: "x", channels: ["SMS"] });
      await settleJobs();
      assert.equal((await deliveries(t.parentUserId, "Within the limit")).SMS.status, "QUEUED");
      const over = (await deliveries(t.parentUserId, "Over the limit")).SMS;
      assert.equal(over.status, "SKIPPED");
      assert.match(over.error, new RegExp(`monthly SMS limit of ${used + 1}`));

      const notices = (await get("/api/v1/me/notifications?type=MESSAGING_LIMIT")).data;
      assert.equal(notices.length, 1, "told once");
      const after = (await get(`${M}/usage`)).data;
      assert.deepEqual([after.limits.SMS, after.months[0].channels.SMS], [used + 1, used + 1]);
      const { rows } = await h.platformPool.query(
        "SELECT count FROM platform_message_usage WHERE tenant_id = $1 AND channel = 'SMS'",
        [h.tenant.id]
      );
      assert.equal(rows[0].count, used + 1, "the refused ones are not counted");
    });

    after(() => h.platformPool.query("DELETE FROM platform_messaging_limits WHERE tenant_id = $1", [h.tenant.id]));
  });

  describe("Messaging: providers and their delivery reports (AUD-033)", () => {
    it("MSG91: sends through the Flow API, and a report with the right token marks it delivered", async () => {
      Object.assign(env.sms, { driver: "msg91" });
      Object.assign(env.sms.msg91, { authKey: "test-auth-key", baseUrl: mock.base, webhookToken: "hook-token-123" });
      mock.answer = () => ({ status: 200, body: { type: "success", message: "msg91-req-1" } });
      await call("PUT", `${M}/templates/SMS/MESSAGE`, {
        dltTemplateId: "1107200000000000010",
        providerTemplateId: "flow-message-1"
      });
      mock.requests = [];
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Fees due", body: "x", channels: ["SMS"] });
      await settleJobs();
      const [sent] = mock.requests;
      assert.equal(sent.url, "/api/v5/flow/");
      assert.equal(sent.headers.authkey, "test-auth-key");
      assert.deepEqual(
        [sent.body.template_id, sent.body.sender, sent.body.recipients[0].mobiles, sent.body.recipients[0].var2],
        ["flow-message-1", "TSTSCH", "919876541001", "Fees due"]
      );
      const queued = (await deliveries(t.parentUserId, "Fees due")).SMS;
      assert.deepEqual([queued.status, queued.providerMessageId], ["QUEUED", "msg91-req-1"]);

      const report = { data: [{ requestId: "msg91-req-1", report: [{ status: "1", desc: "DELIVERED" }] }] };
      assert.equal((await hook("/sms/msg91/reports", report)).status, 401, "no token");
      assert.equal((await hook("/sms/msg91/reports", report, { "x-webhook-token": "wrong" })).status, 401);
      assert.equal((await deliveries(t.parentUserId, "Fees due")).SMS.status, "QUEUED", "unverified changes nothing");
      const applied = await hook("/sms/msg91/reports", report, { "x-webhook-token": "hook-token-123" });
      assert.equal(applied.status, 200);
      assert.deepEqual(applied.body.data, { received: 1, applied: 1 });
      assert.equal((await deliveries(t.parentUserId, "Fees due")).SMS.status, "DELIVERED");

      /* A late, lower status does not undo it; a form-encoded report (MSG91's other format) is read too */
      const late = new URLSearchParams({
        data: JSON.stringify([{ requestId: "msg91-req-1", report: [{ status: "8", desc: "Submitted" }] }])
      });
      const form = await request("POST", `${HOOKS}/sms/msg91/reports?token=hook-token-123`, {
        as: null,
        raw: late.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded" }
      });
      assert.deepEqual(form.body.data, { received: 1, applied: 0 });
      assert.equal((await deliveries(t.parentUserId, "Fees due")).SMS.status, "DELIVERED");
    });

    it("MSG91: a refusal fails the delivery without retrying", async () => {
      mock.answer = () => ({ status: 200, body: { type: "error", message: "Invalid template" } });
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Refused one", body: "x", channels: ["SMS"] });
      await settleJobs();
      const failed = (await deliveries(t.parentUserId, "Refused one")).SMS;
      assert.equal(failed.status, "FAILED");
      assert.match(failed.error, /MSG91 refused the message: Invalid template/);
    });

    it("the HTTP driver: a report needs the HMAC of its raw body", async () => {
      Object.assign(env.sms, {
        driver: "http",
        httpUrl: `${mock.base}/sms`,
        apiKey: "k",
        webhookSecret: "http-secret"
      });
      mock.answer = () => ({ status: 200, body: { id: "http-msg-1" } });
      mock.requests = [];
      await post(MESSAGES, { userIds: [t.parentUserId], title: "Bus late", body: "x", channels: ["SMS"] });
      await settleJobs();
      assert.equal(mock.requests[0].body.templateId, "1107200000000000010");
      assert.equal(mock.requests[0].headers.authorization, "Bearer k");

      const body = { id: "http-msg-1", status: "FAILED", error: "Handset off" };
      const raw = JSON.stringify(body);
      assert.equal((await hook("/sms/http/reports", body, { "x-signature": sign("wrong", raw) })).status, 401);
      assert.equal((await hook("/sms/http/reports", body)).status, 401);
      const ok = await hook("/sms/http/reports", body, { "x-signature": sign("http-secret", raw) });
      assert.equal(ok.status, 200);
      const failed = (await deliveries(t.parentUserId, "Bus late")).SMS;
      assert.deepEqual([failed.status, failed.error], ["FAILED", "Handset off"]);
    });

    it("WhatsApp (Meta): template message to opted-in families, then SMS when it fails", async () => {
      Object.assign(env.sms, { driver: "memory" });
      Object.assign(env.whatsapp, {
        driver: "meta",
        graphUrl: mock.base,
        phoneNumberId: "1234567890",
        accessToken: "platform-wa-token",
        appSecret: "meta-app-secret",
        verifyToken: "verify-me",
        templates: { MESSAGE: "school_new_message:en" }
      });
      mock.answer = () => ({ status: 200, body: { messages: [{ id: "wamid.ABC" }] } });
      await patch(`${M}/settings`, { routes: { MESSAGE: ["WHATSAPP", "SMS"] } });

      /* Without an opt-in, WhatsApp is skipped and SMS goes instead */
      const noOptIn = (
        await post(`${U}/parents`, {
          user: { firstName: "No", lastName: "OptIn", email: "nooptin@test.school", phone: "9876541002" }
        })
      ).data;
      await post(MESSAGES, {
        userIds: [noOptIn.userId],
        title: "Opt-in check",
        body: "x",
        channels: ["SMS", "WHATSAPP"]
      });
      await settleJobs();
      const skipped = await deliveries(noOptIn.userId, "Opt-in check");
      assert.equal(skipped.WHATSAPP.status, "SKIPPED");
      assert.match(skipped.WHATSAPP.error, /No WhatsApp opt-in/);
      assert.equal(skipped.SMS.status, "QUEUED");

      mock.requests = [];
      const smsBefore = h.modules.outbox.sms.length;
      await post(MESSAGES, {
        userIds: [t.parentUserId],
        title: "PTM Saturday",
        body: "x",
        channels: ["SMS", "WHATSAPP"]
      });
      await settleJobs();
      const [wa] = mock.requests;
      assert.equal(wa.url, "/v21.0/1234567890/messages");
      assert.equal(wa.headers.authorization, "Bearer platform-wa-token");
      assert.deepEqual(
        [wa.body.to, wa.body.template.name, wa.body.template.language.code, wa.body.template.components[0].parameters],
        [
          "919876541001",
          "school_new_message",
          "en",
          [
            { type: "text", text: "Test School" },
            { type: "text", text: "PTM Saturday" }
          ]
        ]
      );
      let state = await deliveries(t.parentUserId, "PTM Saturday");
      assert.deepEqual([state.WHATSAPP.status, state.SMS.status], ["QUEUED", "NOT_NEEDED"]);
      assert.equal(h.modules.outbox.sms.length, smsBefore, "no SMS while WhatsApp got through");

      /* Meta's subscription check */
      const challenge = await request(
        "GET",
        `${HOOKS}/whatsapp/meta?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=4242`,
        { as: null }
      );
      assert.deepEqual([challenge.status, challenge.buffer.toString()], [200, "4242"]);
      const refused = await request(
        "GET",
        `${HOOKS}/whatsapp/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`,
        { as: null }
      );
      assert.equal(refused.status, 403);

      /* A signed status update: failed -> the SMS waiting behind it goes */
      const update = {
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                field: "messages",
                value: {
                  statuses: [{ id: "wamid.ABC", status: "failed", errors: [{ title: "Not a WhatsApp number" }] }]
                }
              }
            ]
          }
        ]
      };
      const raw = JSON.stringify(update);
      assert.equal((await hook("/whatsapp/meta", update, { "x-hub-signature-256": sign("other", raw) })).status, 401);
      assert.equal(
        (await hook("/whatsapp/meta", update, { "x-hub-signature-256": sign("meta-app-secret", raw) })).status,
        200
      );
      await settleJobs();
      state = await deliveries(t.parentUserId, "PTM Saturday");
      assert.deepEqual([state.WHATSAPP.status, state.WHATSAPP.error], ["FAILED", "Not a WhatsApp number"]);
      assert.equal(state.SMS.status, "QUEUED");
      assert.equal(h.modules.outbox.sms.length, smsBefore + 1);
    });

    after(async () => {
      await patch(`${M}/settings`, { routes: { MESSAGE: [] }, sms: { ownSender: false } });
    });
  });

  describe("Messaging: delivery jobs in batches (AUD-080)", () => {
    it("queues one job per channel and batch of people, behind alerts, and delivers each", async () => {
      const { notificationService, DELIVER_BATCH, DELIVER_BULK_JOB, DELIVER_JOB } =
        await import("../../src/modules/communication/notifications/services/notification.service.js");
      const send = (title, userIds) =>
        h.inSchool(() =>
          notificationService.notify(
            { tenantId: h.tenant.id },
            { userIds, type: "MESSAGE", title, body: "x", channels: ["IN_APP", "EMAIL"] }
          )
        );
      const jobsFor = async title => {
        const ids = (await h.model("Notification").find({ title }, { _id: 1 }).lean()).map(n => String(n._id));
        const { rows } = await h.pool.query(
          `SELECT job_name, payload FROM job_outbox WHERE payload->'notificationIds' ?| $1::text[] ORDER BY jsonb_array_length(payload->'notificationIds') DESC`,
          [ids]
        );
        return rows;
      };

      /* People without an account: every delivery is skipped ("No email on file"), which is enough here */
      const many = Array.from({ length: DELIVER_BATCH + 5 }, () => crypto.randomUUID());
      assert.equal(await send("Batch check", many), many.length);
      const jobs = await jobsFor("Batch check");
      assert.deepEqual(
        jobs.map(job => [job.job_name, job.payload.channel, job.payload.notificationIds.length]),
        [
          [DELIVER_BULK_JOB, "EMAIL", DELIVER_BATCH],
          [DELIVER_BULK_JOB, "EMAIL", 5]
        ]
      );

      await send("Single check", [crypto.randomUUID()]);
      assert.deepEqual(
        (await jobsFor("Single check")).map(job => job.job_name),
        [DELIVER_JOB],
        "a message to one person keeps the normal priority"
      );

      await settleJobs();
      const sent = await h.model("Notification").find({ title: "Batch check" }).lean();
      assert.equal(sent.length, many.length);
      for (const notification of sent) {
        assert.deepEqual(
          notification.deliveries.map(d => [d.channel, d.status, d.error ?? null]),
          [
            ["IN_APP", "SENT", null],
            ["EMAIL", "SKIPPED", "No email on file"]
          ]
        );
      }
    });
  });
});

const call = (method, url, body) =>
  request(method, url, { body }).then(res => {
    assert.equal(res.status, 200, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  });
