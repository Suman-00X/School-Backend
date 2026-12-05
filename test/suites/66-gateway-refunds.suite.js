import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startFakeHttp } from "../helpers/fake-services.js";
import { h, request } from "../helpers/harness.js";
import { seededSchool } from "../helpers/seeded-school.js";

/* AUD-026: the production payment-gateway adapter (Razorpay) refunds against a local HTTP
   gateway that behaves like Razorpay's refund API: Basic auth, the X-Refund-Idempotency header
   (the same key returns the refund already made, never a second one), and answers that can be
   errors, refusals or lost. Requests the adapter sends to api.razorpay.com are redirected to it;
   the gateway timeout (10 s) is shortened to 300 ms while a test waits for one. Then the whole
   refund flow of a school runs through the adapter: an answer lost after the gateway paid is
   asked again by the reconciliation with the same key and booked once. */

const RAZORPAY = "https://api.razorpay.com/v1";
const KEYS = { keyId: "rzp_test_SeedSchool", keySecret: "seed-key-secret", webhookSecret: "seed-hook-secret" };
const t = { mode: "ok", made: new Map() };
/* Loaded once the harness has configured the environment */
let env;
let razorpayGateway;
let GATEWAY_TIMEOUT_MS;
let refundService;
let runInTenant;
const show = res => `${res.status} ${JSON.stringify(res.body).slice(0, 300)}`;

/* The fake gateway. Modes: ok; refuse (400); down (503, nothing made); lost (made, then 502);
   slow (made, answers after the adapter's timeout) */
const gateway = request => {
  const match = /^\/payments\/([^/]+)\/refund$/.exec(request.path);
  if (request.method !== "POST" || !match) return { status: 404, body: { error: { description: "Not found" } } };
  if (request.headers.authorization !== `Basic ${Buffer.from(`${KEYS.keyId}:${KEYS.keySecret}`).toString("base64")}`)
    return { status: 401, body: { error: { description: "Authentication failed" } } };
  if (t.mode === "refuse")
    return { status: 400, body: { error: { description: "The payment has been fully refunded already" } } };
  if (t.mode === "down") return { status: 503, body: { error: { description: "Service unavailable" } } };
  const key = request.headers["x-refund-idempotency"];
  let refund = key && t.made.get(key);
  if (!refund) {
    refund = {
      id: `rfnd_fake_${t.made.size + 1}`,
      entity: "refund",
      amount: request.body.amount,
      payment_id: decodeURIComponent(match[1]),
      receipt: request.body.receipt ?? null,
      status: "processed"
    };
    t.made.set(key ?? refund.id, refund);
  }
  if (t.mode === "lost") return { status: 502, body: { error: { description: "Bad gateway" } } };
  if (t.mode === "slow") return { status: 200, body: refund, delayMs: 1500 };
  return { status: 200, body: refund };
};

/* Only while a test waits for a timeout: the adapter's 10 s becomes 300 ms */
const withShortTimeout = async work => {
  const real = AbortSignal.timeout;
  AbortSignal.timeout = ms => {
    t.requestedTimeout = ms;
    return real.call(AbortSignal, 300);
  };
  try {
    return await work();
  } finally {
    AbortSignal.timeout = real;
  }
};

describe("payments: Razorpay refunds against a local gateway (AUD-026)", () => {
  before(async () => {
    env = (await import("../../src/common/config/env.config.js")).default;
    ({ razorpayGateway, GATEWAY_TIMEOUT_MS } = h.modules.gateway);
    ({ refundService } = await import("../../src/modules/finance/payments/services/refund.service.js"));
    ({ runInTenant } = await import("../../src/common/tenancy/context.js"));
    t.fake = await startFakeHttp(gateway);
    t.realFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      const target = String(url instanceof Request ? url.url : url);
      return t.realFetch(target.startsWith(RAZORPAY) ? t.fake.url + target.slice(RAZORPAY.length) : url, init);
    };
  });
  after(async () => {
    globalThis.fetch = t.realFetch;
    await t.fake.close();
  });

  const refund = (key, amountMinor = 25_000) =>
    razorpayGateway.refund(KEYS, {
      paymentId: "pay_adapter_1",
      amountMinor,
      notes: { refundId: key, reason: "Paid twice" },
      idempotencyKey: key
    });

  it("refunds with the school's keys, the idempotency key as header and receipt, and the amount in paise", async () => {
    t.mode = "ok";
    const answer = await refund("key-success");
    assert.deepEqual(answer, { refundId: "rfnd_fake_1", amountMinor: 25_000, status: "PROCESSED" });
    const sent = t.fake.requests.at(-1);
    assert.equal(sent.path, "/payments/pay_adapter_1/refund");
    assert.equal(sent.headers["x-refund-idempotency"], "key-success");
    assert.match(sent.headers["content-type"], /application\/json/);
    assert.deepEqual(sent.body, {
      amount: 25_000,
      speed: "normal",
      notes: { refundId: "key-success", reason: "Paid twice" },
      receipt: "key-success"
    });
  });

  it("asking again with the same key returns the same refund; the gateway pays once", async () => {
    const again = await refund("key-success");
    assert.equal(again.refundId, "rfnd_fake_1");
    assert.equal([...t.made.values()].filter(r => r.receipt === "key-success").length, 1);
  });

  it("a 4xx answer is a refusal (nothing paid), with the gateway's reason", async () => {
    t.mode = "refuse";
    await assert.rejects(refund("key-refused"), error => {
      assert.equal(error.refused, true);
      assert.equal(error.gatewayMessage, "The payment has been fully refunded already");
      return true;
    });
    t.mode = "ok";
  });

  it("a 5xx answer leaves the outcome unknown (not a refusal), so it is asked again later", async () => {
    t.mode = "down";
    await assert.rejects(refund("key-down"), error => {
      assert.equal(error.refused, false);
      assert.match(error.message, /Razorpay refund failed \(503\)/);
      return true;
    });
    t.mode = "ok";
  });

  it("gives up after the gateway timeout, outcome unknown", async () => {
    t.mode = "slow";
    const started = Date.now();
    await withShortTimeout(() =>
      assert.rejects(refund("key-slow"), error => {
        assert.equal(error.name, "TimeoutError");
        assert.ok(!error.refused);
        return true;
      })
    );
    assert.equal(t.requestedTimeout, GATEWAY_TIMEOUT_MS, "every gateway call carries the gateway timeout");
    assert.ok(Date.now() - started < 1400, "did not wait for the slow answer");
    t.mode = "ok";
  });

  it("refuses to call the gateway without keys", async () => {
    await assert.rejects(razorpayGateway.refund({}, { paymentId: "p", amountMinor: 1, idempotencyKey: "k" }));
  });

  describe("a school's refunds through the adapter", () => {
    before(async () => {
      const school = await seededSchool();
      t.school = school;
      const { api } = school;
      await api("PUT", "/finance/payment-settings", school.adminToken, KEYS);

      /* An online payment of 1,000 (taken through the mock gateway, as in tests) */
      const invoices = (await api("GET", "/finance/invoices?limit=100")).data;
      const invoice = invoices.find(i => Number(i.balance) >= 1000 && i.status !== "VOID");
      assert.ok(invoice, "an invoice with 1,000 due");
      const order = (await api("POST", `/finance/invoices/${invoice.id}/payment-orders`, undefined, { amount: 1000 }))
        .data;
      const signature = h.modules.gateway.gatewaySignature(KEYS.keySecret, `${order.orderId}|pay_w3_online`);
      t.payment = (
        await api("POST", "/finance/payments/confirmations", undefined, {
          orderId: order.orderId,
          paymentId: "pay_w3_online",
          signature
        })
      ).data;
      assert.equal(t.payment.status, "SUCCEEDED");

      /* From here on the school's refunds go to "Razorpay" */
      t.savedProvider = env.payments.provider;
      env.payments.provider = "razorpay";
    });
    after(() => {
      env.payments.provider = t.savedProvider;
    });

    const refundOf = (amount, reason) =>
      request("POST", `/api/v1/finance/payments/${t.payment.id}/refunds`, {
        as: t.school.adminToken,
        body: { amount, reason }
      });
    const paymentNow = async () => (await t.school.api("GET", `/finance/payments/${t.payment.id}`)).data;
    const refundNow = async id => (await t.school.api("GET", `/finance/refunds/${id}`)).data;
    /* What the quarter-hourly reconciliation job does for this school */
    const reconcile = () =>
      runInTenant(t.school.tenant.id, () =>
        refundService.resubmitStale({ tenantId: t.school.tenant.id, role: "SYSTEM" }, { olderThanMinutes: 0 })
      );
    const madeFor = refundId => [...t.made.values()].filter(r => r.receipt === refundId);

    it("pays a refund back at once when the gateway answers", async () => {
      t.mode = "ok";
      const res = await refundOf(100, "Overcharged transport");
      assert.equal(res.status, 201, show(res));
      const made = res.body.data;
      assert.equal(made.status, "PROCESSED");
      assert.equal(made.method, "ORIGINAL");
      assert.equal(madeFor(made.id).length, 1);
      assert.equal(made.gatewayRefundId, madeFor(made.id)[0].id);
      const sent = t.fake.requests.at(-1);
      assert.equal(sent.path, "/payments/pay_w3_online/refund");
      assert.equal(sent.headers["x-refund-idempotency"], made.id, "the refund's id is the idempotency key");
      assert.equal(sent.body.amount, 10_000);
      assert.equal((await paymentNow()).refundedAmount, 100);
    });

    it("an answer lost after the gateway paid (5xx): waits, then is asked again with the same key and booked once", async () => {
      t.mode = "lost";
      const res = await refundOf(200, "Answer lost");
      assert.equal(res.status, 201, show(res));
      const waiting = res.body.data;
      assert.equal(waiting.status, "SUBMITTING");
      assert.equal(waiting.refundNumber, null);
      assert.equal(madeFor(waiting.id).length, 1, "the gateway did pay");
      assert.equal((await paymentNow()).refundedAmount, 100, "not booked yet");

      /* While the gateway is still failing, asking again changes nothing */
      assert.deepEqual(await reconcile(), { settled: 0, refused: 0, unknown: 1 });
      assert.equal((await refundNow(waiting.id)).status, "SUBMITTING");

      t.mode = "ok";
      assert.deepEqual(await reconcile(), { settled: 1, refused: 0, unknown: 0 });
      const settled = await refundNow(waiting.id);
      assert.equal(settled.status, "PROCESSED");
      assert.match(settled.refundNumber, /^RFND/);
      assert.equal(settled.gatewayRefundId, madeFor(waiting.id)[0].id);
      assert.equal(madeFor(waiting.id).length, 1, "asked three times, paid once");
      const asked = t.fake.requests.filter(r => r.headers["x-refund-idempotency"] === waiting.id);
      assert.equal(asked.length, 3);
      assert.equal((await paymentNow()).refundedAmount, 300, "booked once");

      assert.deepEqual(await reconcile(), { settled: 0, refused: 0, unknown: 0 }, "nothing left to ask about");
    });

    it("a gateway that times out: the refund waits and is settled by the reconciliation", async () => {
      t.mode = "slow";
      const res = await withShortTimeout(() => refundOf(50, "Slow gateway"));
      assert.equal(res.status, 201, show(res));
      assert.equal(res.body.data.status, "SUBMITTING");
      t.mode = "ok";
      assert.deepEqual(await reconcile(), { settled: 1, refused: 0, unknown: 0 });
      assert.equal((await refundNow(res.body.data.id)).status, "PROCESSED");
      assert.equal(madeFor(res.body.data.id).length, 1);
      assert.equal((await paymentNow()).refundedAmount, 350);
    });

    it("a refusal (4xx) pays nothing: 422, and the request waits for approval again", async () => {
      t.mode = "refuse";
      const before = (await t.school.api("GET", `/finance/refunds?paymentId=${t.payment.id}&limit=100`)).data;
      const res = await refundOf(25, "Refused by the gateway");
      t.mode = "ok";
      assert.equal(res.status, 422, show(res));
      assert.match(res.body.message, /did not accept the refund: The payment has been fully refunded already/);
      const after = (await t.school.api("GET", `/finance/refunds?paymentId=${t.payment.id}&limit=100`)).data;
      const added = after.filter(r => !before.some(b => b.id === r.id));
      assert.equal(added.length, 1);
      assert.equal(added[0].status, "REQUESTED");
      assert.equal(madeFor(added[0].id).length, 0);
      assert.equal((await paymentNow()).refundedAmount, 350);
    });
  });
});
