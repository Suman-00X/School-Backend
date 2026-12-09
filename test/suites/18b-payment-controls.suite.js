import assert from "node:assert/strict";
import { formatDay } from "../../src/common/utils/format.util.js";
import { describe, it } from "node:test";
import { addDays, todayIn } from "../../src/common/utils/date.util.js";
import { h, world, request, get, post, settleJobs, uuid } from "../helpers/harness.js";
import { pdfText, pdfTextRuns } from "../helpers/pdf.js";

/* Controls on money coming in: idempotent payment and refund requests, duplicate counter
   payments, voiding a payment recorded by mistake (AUD-012); the dates a counter payment may
   carry (AUD-014); gateway refunds asked outside any transaction, once (AUD-009); online
   payments checked with the gateway, flagged or reconciled (AUD-051); the receipt's fee table
   (AUD-058); gross and net figures on the fee dashboards (AUD-063) */

const F = "/api/v1/finance";
const ME = "/api/v1/me";
const L = "/api/v1/finance/ledger";
const KEY_SECRET = "school-one-key-secret-7Hq2";
const WEBHOOK_SECRET = "school-one-webhook-secret-Zp4";

/* Values shared by the tests below */
const c = {};

const invoiceOf = async id => (await get(`${F}/invoices/${id}`)).data;
const payWith = (invoiceId, body, { key, as = h.tokens.office } = {}) =>
  request("POST", `${F}/invoices/${invoiceId}/payments`, {
    as,
    body,
    headers: key ? { "Idempotency-Key": key } : {}
  });
const journalOf = async (sourceType, sourceId) =>
  (await get(`${L}/journal-entries?sourceType=${sourceType}&sourceId=${sourceId}&limit=100`)).data;
const linesOf = entry => entry.lines.map(l => [l.account.code, l.debit, l.credit]).sort();

describe("finance: payment controls", () => {
  it("bills students for the payment-control tests", async () => {
    const plan = await post(`${F}/installment-plans`, {
      name: "Payment controls annual",
      installments: [{ name: "Annual", dueDate: "2026-12-15", sharePercent: 100 }]
    });
    const bill = async (name, classId, studentIds) =>
      (
        await post(`${F}/invoices/generation`, {
          feeStructureId: (
            await post(`${F}/fee-structures`, {
              name,
              classId,
              items: [{ feeHeadId: world.tuition.id, amount: 6000 }],
              installmentPlanIds: [plan.data.id],
              defaultInstallmentPlanId: plan.data.id,
              chargesLateFee: false
            })
          ).data.id,
          studentIds
        })
      ).data.invoices;
    [c.invoice] = await bill("Class 2 payment-control fees", world.c2.id, [world.s3.id]);
    const siblings = await bill("Class 1 payment-control fees", world.c1.id, [world.s1.id, world.s2.id]);
    c.s1Invoice = siblings.find(i => i.studentId === world.s1.id);
    c.s2Invoice = siblings.find(i => i.studentId === world.s2.id);
    assert.ok(c.invoice.total > 0 && c.s1Invoice.total > 0 && c.s2Invoice.total > 0);
  });

  it("records a payment once however often the same request is sent with one Idempotency-Key", async () => {
    const key = uuid();
    const body = { amount: 500, method: "CASH" };
    /* Eight at once, more than a school's five pooled connections: a payment's transaction
       never takes a second connection (AUD-001), so the burst cannot freeze the school */
    const responses = await Promise.all(Array.from({ length: 8 }, () => payWith(c.invoice.id, body, { key })));
    assert.deepEqual(
      responses.map(r => r.status),
      Array(8).fill(201)
    );
    const receipts = new Set(responses.map(r => r.body.data.receiptNumber));
    assert.equal(receipts.size, 1, "one receipt number");
    for (const res of responses) assert.deepEqual(res.body, responses[0].body);
    const invoice = await invoiceOf(c.invoice.id);
    assert.equal(invoice.payments.length, 1);
    assert.equal(invoice.amountPaid, 500);
    c.cash = responses[0].body.data;

    /* Later, the stored response; another key is another request (here: a likely duplicate) */
    const again = await payWith(c.invoice.id, body, { key });
    assert.equal(again.status, 201);
    assert.equal(again.headers.get("idempotent-replayed"), "true");
    assert.deepEqual(again.body, responses[0].body);

    /* The same key for a different request */
    const reused = await payWith(c.invoice.id, { amount: 501, method: "CASH" }, { key });
    assert.equal(reused.status, 422);
    assert.match(reused.body.message, /Idempotency-Key was already used for a different request/);
    /* Another user's key is their own */
    const accountants = await payWith(c.invoice.id, { amount: 501, method: "CASH" }, { key, as: h.tokens.accountant });
    assert.equal(accountants.status, 201);
    c.second = accountants.body.data;

    const bad = await payWith(c.invoice.id, body, { key: "short" });
    assert.equal(bad.status, 400);
    assert.equal((await invoiceOf(c.invoice.id)).payments.length, 2);
  });

  it("refuses a counter payment that repeats one just recorded, unless confirmed", async () => {
    const repeat = await payWith(c.invoice.id, { amount: 500, method: "CASH" }, { key: uuid() });
    assert.equal(repeat.status, 409);
    assert.match(
      repeat.body.message,
      new RegExp(`^Possible duplicate: A CASH payment of ₹500\\.00 was recorded on ${c.invoice.invoiceNumber} `)
    );
    assert.equal(repeat.body.error.details[0].duplicateOf.receiptNumber, c.cash.receiptNumber);
    /* A different amount is another payment */
    const other = await payWith(c.invoice.id, { amount: 250, method: "CASH" });
    assert.equal(other.status, 201);
    c.third = other.body.data;
    /* Confirmed: recorded */
    const confirmed = await payWith(c.invoice.id, { amount: 500, method: "CASH", confirmDuplicate: true });
    assert.equal(confirmed.status, 201);
    c.confirmed = confirmed.body.data;
    assert.notEqual(confirmed.body.data.receiptNumber, c.cash.receiptNumber);

    /* A cheque is one instrument: the same cheque on the same invoice is a duplicate at any amount */
    const cheque = { method: "CHEQUE", reference: "CHQ-CTRL-000111" };
    const chequePaid = await payWith(c.s1Invoice.id, { ...cheque, amount: 300 });
    assert.equal(chequePaid.status, 201);
    /* P2: the method and its reference on one line of the receipt, not wrapped beside the label */
    const chequeReceipt = pdfText((await request("GET", `${F}/payments/${chequePaid.body.data.id}/receipt`)).buffer);
    assert.ok(chequeReceipt.split("\n").includes("Cheque (CHQ-CTRL-000111)"), chequeReceipt);
    const sameCheque = await payWith(c.s1Invoice.id, { ...cheque, amount: 200 });
    assert.equal(sameCheque.status, 409);
    assert.match(sameCheque.body.message, /CHEQUE CHQ-CTRL-000111 is already recorded on/);
    /* One cheque paying a sibling's invoice too: another invoice, so allowed */
    assert.equal((await payWith(c.s2Invoice.id, { ...cheque, amount: 300 })).status, 201);
  });

  it("refunds once for one Idempotency-Key", async () => {
    const key = uuid();
    const body = { amount: 50, method: "CASH", reason: "Overcharged" };
    const responses = await Promise.all(
      [1, 2, 3].map(() =>
        request("POST", `${F}/payments/${c.second.id}/refunds`, { body, headers: { "Idempotency-Key": key } })
      )
    );
    assert.deepEqual(
      responses.map(r => r.status),
      [201, 201, 201]
    );
    assert.equal(new Set(responses.map(r => r.body.data.id)).size, 1);
    const refunds = await get(`${F}/refunds?paymentId=${c.second.id}`);
    assert.equal(refunds.meta.total, 1);
    assert.equal((await get(`${F}/payments/${c.second.id}`)).data.refundedAmount, 50);
  });

  it("takes one parent payment order per Idempotency-Key", async () => {
    const key = uuid();
    const start = () =>
      request("POST", `${ME}/students/${world.s1.id}/invoices/${c.s1Invoice.id}/payment-orders`, {
        as: h.tokens.mother,
        body: { amount: 1000 },
        headers: { "Idempotency-Key": key }
      });
    const [first, second] = await Promise.all([start(), start()]);
    assert.deepEqual([first.status, second.status], [201, 201]);
    assert.equal(first.body.data.orderId, second.body.data.orderId);
    assert.equal(first.body.data.paymentId, second.body.data.paymentId);
    const pending = (await invoiceOf(c.s1Invoice.id)).payments.filter(p => p.status === "PENDING");
    assert.equal(pending.length, 1);
    c.order = first.body.data;

    const { gatewaySignature: sign } = h.modules.gateway;
    const confirmation = {
      orderId: c.order.orderId,
      paymentId: "pay_ctrl_1",
      signature: sign(KEY_SECRET, `${c.order.orderId}|pay_ctrl_1`)
    };
    const confirmKey = uuid();
    const confirm = () =>
      request("POST", `${ME}/payments/confirmations`, {
        as: h.tokens.mother,
        body: confirmation,
        headers: { "Idempotency-Key": confirmKey }
      });
    const confirmed = await confirm();
    assert.equal(confirmed.status, 200);
    const replay = await confirm();
    assert.equal(replay.headers.get("idempotent-replayed"), "true");
    assert.deepEqual(replay.body, confirmed.body);
    c.online = confirmed.body.data;
  });

  it("lets only an administrator void a counter payment recorded by mistake", async () => {
    const before = await invoiceOf(c.invoice.id);
    const url = `${F}/payments/${c.confirmed.id}/void`;
    await post(url, { reason: "Keyed twice" }, { as: h.tokens.accountant }, 403);
    await post(url, { reason: "Keyed twice" }, { as: h.tokens.office }, 403);
    await post(url, {}, {}, 400);

    const voided = await post(url, { reason: "Keyed twice" }, {}, 200);
    assert.equal(
      voided.message,
      `Receipt ${c.confirmed.receiptNumber} voided. ₹500.00 is due on ${c.invoice.invoiceNumber} again`
    );
    assert.equal(voided.data.status, "VOIDED");
    assert.equal(voided.data.voidReason, "Keyed twice");
    assert.equal(voided.data.voidedByName, "Ada Admin");
    const after = await invoiceOf(c.invoice.id);
    assert.equal(after.amountPaid, before.amountPaid - 500);
    assert.equal(after.balance, before.balance + 500);

    /* The receipt keeps its number and says VOID */
    const receipt = await request("GET", `${F}/payments/${c.confirmed.id}/receipt`);
    assert.equal(receipt.status, 200);
    const text = pdfText(receipt.buffer);
    assert.match(text, /VOID/);
    assert.match(text, /Keyed twice/);

    /* A reversing journal entry, linked to the receipt's */
    const entries = await journalOf("PAYMENT", c.confirmed.id);
    const received = entries.find(e => e.event === "received");
    const reversal = entries.find(e => e.event === "voided");
    assert.equal(reversal.reversalOfId, received.id);
    assert.deepEqual(linesOf(reversal), [
      ["1000", 0, 500],
      ["1100", 500, 0]
    ]);

    /* Once */
    const twice = await request("POST", url, { body: { reason: "Again" } });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.message, `Receipt ${c.confirmed.receiptNumber} was already voided`);

    /* Left out of the student's statement, kept on the invoice's list as VOIDED */
    assert.equal(after.payments.find(p => p.id === c.confirmed.id).status, "VOIDED");
    const voidedList = await get(`${F}/payments?status=VOIDED`);
    assert.ok(voidedList.data.some(p => p.id === c.confirmed.id));

    /* The trail records that a reason was given, not its words (AUD-016: no free text in the audit log) */
    const audit = await h.modules.AuditLog.findOne({ permission: "finance.payments.void" }).lean();
    assert.equal(audit.payload.reason, "[redacted]");
  });

  it("refunds, never voids, online payments and payments with refunds", async () => {
    const online = await request("POST", `${F}/payments/${c.online.id}/void`, { body: { reason: "Mistake" } });
    assert.equal(online.status, 422);
    assert.match(online.body.message, /online payment: the payment gateway holds the money, so refund it instead/);
    const refunded = await request("POST", `${F}/payments/${c.second.id}/void`, { body: { reason: "Mistake" } });
    assert.equal(refunded.status, 422);
    assert.match(refunded.body.message, /has refunds or left credit/);

    /* A refund request waiting for approval blocks a void too */
    const request_ = await post(
      `${F}/payments/${c.third.id}/refunds`,
      { amount: 10, method: "CASH", reason: "Waiting" },
      { as: h.tokens.accountant }
    );
    assert.equal(request_.data.status, "REQUESTED");
    const waiting = await request("POST", `${F}/payments/${c.third.id}/void`, { body: { reason: "Mistake" } });
    assert.equal(waiting.status, 422);
    assert.match(waiting.body.message, /waiting for approval; reject it before voiding/);
    await post(`${F}/refunds/${request_.data.id}/rejection`, { reason: "Not needed" }, {}, 200);
  });
});

describe("finance: counter payment dates", () => {
  const today = todayIn("Asia/Kolkata");
  const S = `${F}/settings`;

  it("issues an invoice dated a month ago", async () => {
    const plan = await post(`${F}/installment-plans`, {
      name: "Payment dates annual",
      installments: [{ name: "Annual", dueDate: "2026-12-20", sharePercent: 100 }]
    });
    const structure = await post(`${F}/fee-structures`, {
      name: "Class 2 payment-date fees",
      classId: world.c2.id,
      items: [{ feeHeadId: world.tuition.id, amount: 5000 }],
      installmentPlanIds: [plan.data.id],
      defaultInstallmentPlanId: plan.data.id,
      chargesLateFee: false
    });
    const issued = await post(`${F}/invoices/generation`, {
      feeStructureId: structure.data.id,
      studentIds: [world.s3.id],
      issueDate: addDays(today, -30)
    });
    c.dated = issued.data.invoices[0];
    assert.equal((await invoiceOf(c.dated.id)).issueDate, addDays(today, -30));
  });

  it("shows the back-dating window in the finance settings", async () => {
    const settings = (await get(S, { as: h.tokens.office })).data;
    assert.equal(settings.paymentBackdateDays, 7, "a week by default");
    assert.equal(settings.today, today);
    assert.equal(settings.earliestPaymentDate, addDays(today, -7));
    await request("PATCH", S, { as: h.tokens.accountant, body: { paymentBackdateDays: 30 } }).then(res =>
      assert.equal(res.status, 403)
    );
    await request("PATCH", S, { body: { paymentBackdateDays: 366 } }).then(res => assert.equal(res.status, 400));
  });

  it("refuses a payment dated in the future or before its invoice was issued", async () => {
    const future = await payWith(c.dated.id, { amount: 10, method: "CASH", paidAt: addDays(today, 1) });
    assert.equal(future.status, 422);
    assert.equal(
      future.body.message,
      `The payment date cannot be in the future (it is ${formatDay(today)} at the school)`
    );
    const early = await payWith(
      c.dated.id,
      { amount: 10, method: "CASH", paidAt: addDays(today, -31), backdateReason: "Old cheque" },
      { as: h.tokens.admin }
    );
    assert.equal(early.status, 422);
    assert.equal(
      early.body.message,
      `The payment date cannot be before ${c.dated.invoiceNumber} was issued on ${formatDay(addDays(today, -30))}`
    );
  });

  it("takes dates within the window from anyone who collects, older ones from an administrator with a reason", async () => {
    const recent = await payWith(c.dated.id, { amount: 10, method: "CASH", paidAt: addDays(today, -3) });
    assert.equal(recent.status, 201);
    c.backdated = recent.body.data;
    assert.equal(c.backdated.backdateReason, null);
    /* The receipt, the ledger and the collection reports keep the school's date */
    const [entry] = await journalOf("PAYMENT", c.backdated.id);
    assert.equal(entry.entryDate, addDays(today, -3));
    assert.match(
      pdfText((await request("GET", `${F}/payments/${c.backdated.id}/receipt`)).buffer),
      new RegExp(`Date\\s*${formatDay(addDays(today, -3))}`)
    );

    const old = await payWith(c.dated.id, { amount: 11, method: "CASH", paidAt: addDays(today, -10) });
    assert.equal(old.status, 422);
    assert.match(old.body.message, /^A payment can be dated at most 7 days back/);
    const noReason = await payWith(
      c.dated.id,
      { amount: 11, method: "CASH", paidAt: addDays(today, -10) },
      { as: h.tokens.admin }
    );
    assert.equal(noReason.status, 422);
    assert.equal(
      noReason.body.message,
      `${formatDay(addDays(today, -10))} is more than 7 days back: give a backdateReason`
    );
    const withReason = await payWith(
      c.dated.id,
      { amount: 11, method: "CASH", paidAt: addDays(today, -10), backdateReason: "Receipt book entry from the trip" },
      { as: h.tokens.admin }
    );
    assert.equal(withReason.status, 201);
    assert.equal(withReason.body.data.backdateReason, "Receipt book entry from the trip");
    c.overridden = withReason.body.data;

    /* 0: today only */
    await request("PATCH", S, { body: { paymentBackdateDays: 0 } }).then(res => {
      assert.equal(res.status, 200);
      assert.match(res.body.message, /counter payments are dated today/);
    });
    const yesterday = await payWith(c.dated.id, { amount: 12, method: "CASH", paidAt: addDays(today, -1) });
    assert.equal(yesterday.status, 422);
    await request("PATCH", S, { body: { paymentBackdateDays: 7 } });
  });

  it("lists every receipt recorded on a day in that day's collections, with the date paid", async () => {
    const csvFor = async day =>
      (
        await request("GET", `/api/v1/reports/exports/fee-collections?format=csv&from=${day}&to=${day}`, {
          as: h.tokens.accountant
        })
      ).buffer.toString();
    const todays = await csvFor(today);
    assert.match(todays.split("\r\n")[0], /Recorded on,Paid on,Receipt,/);
    assert.ok(todays.includes(`${today},${addDays(today, -3)},${c.backdated.receiptNumber}`));
    assert.ok(todays.includes(c.overridden.receiptNumber));
    assert.match(todays, /Receipt book entry from the trip/);
    /* Not again on the day it is dated */
    assert.ok(!(await csvFor(addDays(today, -3))).includes(c.backdated.receiptNumber));
  });
});

describe("finance: gateway refunds outside the transaction", () => {
  const gateway = () => h.modules.gateway.paymentGateway();
  /* Replace the (mock) gateway's refund for one test */
  const withRefund = async (replacement, fn) => {
    const real = gateway().refund;
    gateway().refund = (credentials, args) => replacement(real, credentials, args);
    try {
      return await fn();
    } finally {
      gateway().refund = real;
    }
  };
  const refundOf = (amount, reason) =>
    request("POST", `${F}/payments/${c.online.id}/refunds`, { body: { amount, reason } });
  const journalCount = async refundId => (await journalOf("REFUND", refundId)).length;

  it("asks the gateway with no row locked, then numbers and books the refund", async () => {
    const keys = [];
    let release;
    const held = new Promise(resolve => (release = resolve));
    const res = await withRefund(
      async (real, credentials, args) => {
        keys.push(args.idempotencyKey);
        await held;
        return real(credentials, args);
      },
      async () => {
        const pending = refundOf(100, "Gateway slow");
        for (let i = 0; i < 300 && !keys.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(keys.length, 1, "the gateway was asked");
        /* Nothing is locked meanwhile: the payment row is free */
        const client = await h.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT id FROM payments WHERE id = $1 FOR UPDATE NOWAIT", [c.online.id]);
          await client.query("ROLLBACK");
        } finally {
          client.release();
        }
        const waiting = await get(`${F}/refunds?paymentId=${c.online.id}&status=SUBMITTING`);
        assert.equal(waiting.meta.total, 1);
        assert.equal(waiting.data[0].refundNumber, null, "numbered only once the gateway accepts it");
        release();
        return pending;
      }
    );
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, "PROCESSED");
    assert.match(res.body.data.refundNumber, /^RFND26-\d{6}$/);
    assert.deepEqual(keys, [res.body.data.id], "the refund's id is the idempotency key");
    assert.equal(await journalCount(res.body.data.id), 1);
    assert.equal((await get(`${F}/payments/${c.online.id}`)).data.refundedAmount, 100);
  });

  it("asks again about a refund whose answer was lost, with the same key, and books it once", async () => {
    const keys = [];
    const first = await withRefund(
      async (real, credentials, args) => {
        keys.push(args.idempotencyKey);
        await real(credentials, args);
        throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      },
      () => post(`${F}/payments/${c.online.id}/refunds`, { amount: 50, reason: "Answer lost" })
    );
    assert.equal(first.data.status, "SUBMITTING");
    assert.equal(first.data.refundNumber, null);
    assert.match(first.message, /sent to the payment gateway .* The gateway has not answered yet/);
    /* Not in the books yet, and it cannot be approved (paid) a second time */
    assert.equal((await get(`${F}/payments/${c.online.id}`)).data.refundedAmount, 100);
    const again = await request("POST", `${F}/refunds/${first.data.id}/approval`, {});
    assert.equal(again.status, 409);
    assert.match(again.body.message, /waiting for the payment gateway's answer/);
    /* While it waits, its amount is set aside: at most 850 more can be asked for */
    const tooMuch = await refundOf(900, "Too much");
    assert.equal(tooMuch.status, 422);

    /* The reconciliation job leaves recent ones alone, then asks the gateway again */
    await h.modules.jobs.enqueue("finance.reconcilePayments", { tenantId: h.tenant.id });
    await settleJobs();
    assert.equal((await get(`${F}/refunds/${first.data.id}`)).data.status, "SUBMITTING");
    await h.pool.query("UPDATE payment_refunds SET updated_at = now() - interval '1 hour' WHERE id = $1", [
      first.data.id
    ]);
    await withRefund(
      async (real, credentials, args) => {
        keys.push(args.idempotencyKey);
        return real(credentials, args);
      },
      async () => {
        await h.modules.jobs.enqueue("finance.reconcilePayments", { tenantId: h.tenant.id });
        await settleJobs();
      }
    );
    const settled = (await get(`${F}/refunds/${first.data.id}`)).data;
    assert.equal(settled.status, "PROCESSED");
    assert.match(settled.refundNumber, /^RFND26-\d{6}$/);
    assert.deepEqual(keys, [first.data.id, first.data.id], "asked twice with one key: one refund at the gateway");
    assert.equal(await journalCount(first.data.id), 1);
    assert.equal((await get(`${F}/payments/${c.online.id}`)).data.refundedAmount, 150);
  });

  it("records a refund whose answer came by webhook as that refund, not a second one", async () => {
    let made;
    const first = await withRefund(
      async (real, credentials, args) => {
        made = await real(credentials, args);
        throw new Error("socket hang up");
      },
      () => post(`${F}/payments/${c.online.id}/refunds`, { amount: 30, reason: "Webhook answers" })
    );
    assert.equal(first.data.status, "SUBMITTING");
    const before = (await get(`${F}/refunds?paymentId=${c.online.id}`)).meta.total;
    const body = JSON.stringify({
      event: "refund.processed",
      payload: {
        refund: {
          entity: {
            id: made.refundId,
            payment_id: "pay_ctrl_1",
            amount: 3000,
            status: "processed",
            receipt: first.data.id
          }
        }
      }
    });
    const hook = await request("POST", `/api/v1/public/payments/razorpay/${h.tenant.id}/webhook`, {
      as: null,
      raw: body,
      headers: { "x-razorpay-signature": h.modules.gateway.gatewaySignature(WEBHOOK_SECRET, body) }
    });
    assert.equal(hook.body.data.handled, true);
    const refund = (await get(`${F}/refunds/${first.data.id}`)).data;
    assert.deepEqual([refund.status, refund.gatewayRefundId], ["PROCESSED", made.refundId]);
    assert.equal((await get(`${F}/refunds?paymentId=${c.online.id}`)).meta.total, before, "no dashboard refund");
    assert.equal(await journalCount(first.data.id), 1);
    assert.equal((await get(`${F}/payments/${c.online.id}`)).data.refundedAmount, 180);
  });

  it("leaves a refund the gateway refused waiting for approval, with the gateway's reason", async () => {
    const refused = await withRefund(
      async () => {
        throw Object.assign(new Error("Razorpay refund failed (400)"), {
          refused: true,
          gatewayMessage: "The balance is not enough"
        });
      },
      () => refundOf(20, "Refused")
    );
    assert.equal(refused.status, 422);
    assert.match(refused.body.message, /^The payment gateway did not accept the refund: The balance is not enough\./);
    const [waiting] = (await get(`${F}/refunds?paymentId=${c.online.id}&status=REQUESTED`)).data;
    assert.equal(waiting.refundNumber, null);
    assert.equal(waiting.approvedBy, null);
    assert.equal(waiting.gatewayError, "The payment gateway did not accept the refund: The balance is not enough");
    assert.equal((await get(`${F}/payments/${c.online.id}`)).data.refundedAmount, 180);
    /* Approved again later, the gateway pays it */
    const approved = await post(`${F}/refunds/${waiting.id}/approval`, {}, {}, 200);
    assert.equal(approved.data.status, "PROCESSED");
    assert.equal(approved.data.gatewayError, null);
  });
});

describe("finance: online payments checked with the gateway", () => {
  const gateway = () => h.modules.gateway.paymentGateway();
  const sign = (orderId, paymentId) => h.modules.gateway.gatewaySignature(KEY_SECRET, `${orderId}|${paymentId}`);
  const order = async amount =>
    (await post(`${F}/invoices/${c.s1Invoice.id}/payment-orders`, { amount }, { as: h.tokens.office })).data;
  const confirm = (orderId, paymentId) =>
    request("POST", `${F}/payments/confirmations`, {
      as: h.tokens.office,
      body: { orderId, paymentId, signature: sign(orderId, paymentId) }
    });
  const statusOf = async paymentId => (await get(`${F}/payments/${paymentId}`)).data.status;
  const runJob = async () => {
    await h.modules.jobs.enqueue("finance.reconcilePayments", { tenantId: h.tenant.id });
    await settleJobs();
  };
  const age = (paymentId, interval) =>
    h.pool.query(`UPDATE payments SET created_at = now() - interval '${interval}' WHERE id = $1`, [paymentId]);

  it("gives every call to Razorpay a timeout", async () => {
    const { razorpayGateway } = h.modules.gateway;
    const real = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push([String(url).replace(/\?.*/, ""), init?.signal instanceof AbortSignal]);
      return new Response(JSON.stringify({ id: "x", amount: 100, currency: "INR", status: "captured", items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };
    try {
      const keys = { keyId: "rzp_test_timeouts", keySecret: "secret" };
      await razorpayGateway.createOrder(keys, { amountMinor: 100, currency: "INR", receipt: "INV" });
      await razorpayGateway.refund(keys, { paymentId: "pay_x", amountMinor: 100, idempotencyKey: uuid() });
      await razorpayGateway.fetchPayment(keys, { paymentId: "pay_x" });
      await razorpayGateway.orderPayments(keys, "order_x");
      await razorpayGateway.settlements(keys, { from: new Date(), to: new Date() });
      await razorpayGateway.testConnection(keys);
    } finally {
      globalThis.fetch = real;
    }
    assert.equal(calls.length, 6);
    assert.deepEqual(
      calls.filter(([, timed]) => !timed),
      [],
      "every call carries an AbortSignal"
    );
  });

  it("confirms a checkout only once the gateway has captured the payment", async () => {
    const o = await order(1000);
    gateway().simulatePayment(o.orderId, { paymentId: "pay_rec_auth", status: "authorized" });
    const authorized = await confirm(o.orderId, "pay_rec_auth");
    assert.equal(authorized.status, 422);
    assert.match(authorized.body.message, /^The payment gateway has not captured this payment yet\./);
    assert.equal(await statusOf(o.paymentId), "PENDING");
    gateway().simulatePayment(o.orderId, { paymentId: "pay_rec_auth", status: "captured" });
    const captured = await confirm(o.orderId, "pay_rec_auth");
    assert.equal(captured.status, 200);
    assert.equal(captured.body.data.status, "SUCCEEDED");
  });

  it("flags a payment the gateway reports for another amount, and tells finance staff", async () => {
    const o = await order(500);
    gateway().simulatePayment(o.orderId, { paymentId: "pay_rec_low", amountMinor: 100 });
    const low = await confirm(o.orderId, "pay_rec_low");
    assert.equal(low.status, 422);
    assert.match(low.body.message, /differs from this payment order, so it was not recorded as paid/);
    const flagged = (await get(`${F}/payments?needsReview=true`, { as: h.tokens.accountant })).data;
    const row = flagged.find(p => p.id === o.paymentId);
    assert.equal(row.status, "PENDING");
    assert.equal(row.reviewReason, "The gateway reported payment pay_rec_low of 1.00 INR for this order of 500.00 INR");
    await settleJobs();
    for (const token of [h.tokens.admin, h.tokens.accountant]) {
      const notices = (await get(`${ME}/notifications?type=PAYMENT_REVIEW&limit=100`, { as: token })).data;
      assert.ok(
        notices.some(n => n.data.paymentId === o.paymentId && /pay_rec_low of 1\.00 INR/.test(n.body)),
        "administrators and accountants are told"
      );
    }
    /* The reconciliation job leaves it for a person */
    await age(o.paymentId, "3 days");
    await runJob();
    assert.equal(await statusOf(o.paymentId), "PENDING");
  });

  it("settles an order paid at the gateway whose callback and webhook were lost, and expires unpaid ones", async () => {
    const paid = await order(200);
    const unpaid = await order(300);
    gateway().simulatePayment(paid.orderId, { paymentId: "pay_rec_lost" });
    await runJob();
    assert.equal(await statusOf(paid.paymentId), "PENDING", "too recent to look up");

    await age(paid.paymentId, "20 minutes");
    await age(unpaid.paymentId, "20 minutes");
    await runJob();
    const settled = (await get(`${F}/payments/${paid.paymentId}`)).data;
    assert.equal(settled.status, "SUCCEEDED");
    assert.match(settled.receiptNumber, /^RCPT26-\d{6}$/);
    assert.equal(settled.gatewayPaymentId, "pay_rec_lost");
    const audited = await h.modules.AuditLog.findOne({ entityId: paid.paymentId, userId: "SYSTEM" }).lean();
    assert.equal(audited?.payload.source, "RECONCILIATION", "the job's settlement is in the audit trail (AUD-064)");
    assert.equal(await statusOf(unpaid.paymentId), "PENDING", "not expired yet");

    await age(unpaid.paymentId, "2 days");
    await runJob();
    assert.equal(await statusOf(unpaid.paymentId), "EXPIRED");

    /* Paid after all: the capture still settles it */
    const body = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_rec_late", order_id: unpaid.orderId, amount: 30000 } } }
    });
    const hook = await request("POST", `/api/v1/public/payments/razorpay/${h.tenant.id}/webhook`, {
      as: null,
      raw: body,
      headers: { "x-razorpay-signature": h.modules.gateway.gatewaySignature(WEBHOOK_SECRET, body) }
    });
    assert.equal(hook.body.data.handled, true);
    assert.equal(await statusOf(unpaid.paymentId), "SUCCEEDED");
  });
});

describe("finance: fee receipt layout", () => {
  /* The receipt's fee table, drawn on its own: lines with several concessions each */
  const render = async lines => {
    const { renderPdf } = await import("../../src/common/export/exporters.js");
    const { drawReceiptLines } = await import("../../src/modules/finance/payments/services/receipt.service.js");
    return renderPdf(doc => drawReceiptLines(doc, lines, amount => `Rs ${Number(amount).toFixed(2)}`));
  };
  const line = (n, concessions) => ({
    description: `Fee ${n}`,
    amount: 1000,
    discount: concessions.length * 100,
    netAmount: 1000 - concessions.length * 100,
    concessions: concessions.map((name, i) => ({ name: `${name} ${n}.${i + 1}`, amount: 100 }))
  });
  /* Rows of the Fee column, top to bottom: each must be at least a line below the one before */
  const feeColumn = runs => runs.filter(run => run.x < 100);
  const assertNoOverlap = rows => {
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].page !== rows[i - 1].page) continue;
      assert.ok(
        rows[i].top - rows[i - 1].top >= 9,
        `"${rows[i].text}" is drawn ${rows[i].top - rows[i - 1].top}pt under "${rows[i - 1].text}"`
      );
    }
  };

  it("prints each fee line's concessions under it, never over the next line", async () => {
    const runs = pdfTextRuns(
      await render([line(1, ["Merit", "Sibling"]), line(2, ["Merit", "Sibling", "Staff ward"]), line(3, [])])
    );
    const rows = feeColumn(runs);
    assert.deepEqual(
      rows.map(row => row.text.trim()),
      ["Fee", "Fee 1", "Merit 1.1", "Sibling 1.2", "Fee 2", "Merit 2.1", "Sibling 2.2", "Staff ward 2.3", "Fee 3"]
    );
    assertNoOverlap(rows);
    /* A concession's amount sits on its own row */
    const merit = rows.find(row => row.text.includes("Merit 1.1"));
    assert.ok(runs.some(run => run.text === "- Rs 100.00" && Math.abs(run.top - merit.top) < 1));
  });

  it("wraps long fee names and continues on a new page under the headings", async () => {
    const lines = Array.from({ length: 30 }, (_, i) =>
      line(i + 1, i === 0 ? ["A concession with a long name that is printed in full"] : ["Merit"])
    );
    lines[0].description = "Annual development and infrastructure fee for the academic year, first instalment";
    const runs = pdfTextRuns(await render(lines));
    const rows = feeColumn(runs);
    assert.ok(Math.max(...runs.map(run => run.page)) >= 2, "two pages");
    assert.deepEqual(
      rows.filter(row => row.text === "Fee").map(row => row.page),
      [1, 2],
      "headings again on the new page"
    );
    assertNoOverlap(rows);
    assert.ok(
      rows.some(row => row.text.trim() === "Merit 30.1"),
      "the last concession is printed"
    );
  });
});

describe("finance: received, refunded and net on the fee dashboards", () => {
  const today = todayIn("Asia/Kolkata");
  const overview = async () => (await get("/api/v1/reports/dashboards/overview")).data.fees;
  const thisMonth = async () =>
    (
      await get(`/api/v1/reports/dashboards/fees?from=${today.slice(0, 8)}01&to=${today}`)
    ).data.collections.byMonth.find(m => m.month === today.slice(0, 7));

  it("bounds this month's receipts to the month and shows what was refunded in it", async () => {
    const before = await overview();
    assert.equal(before.collectedThisMonth, before.receivedThisMonth, "the older name is the gross figure");
    assert.equal(
      before.netCollectedThisMonth,
      Math.round((before.receivedThisMonth - before.refundedThisMonth) * 100) / 100
    );

    /* A receipt dated next month (written directly: the API refuses future dates) is not this month's */
    const later = await payWith(c.invoice.id, { amount: 70, method: "CASH" });
    assert.equal(later.status, 201);
    await h.pool.query("UPDATE payments SET paid_at = paid_at + interval '40 days' WHERE id = $1", [
      later.body.data.id
    ]);
    const after = await overview();
    assert.equal(after.receivedThisMonth, before.receivedThisMonth);
    assert.equal(after.receivedThisYear, before.receivedThisYear + 70, "the year counts it");

    const monthBefore = await thisMonth();
    await post(`${F}/payments/${c.third.id}/refunds`, { amount: 100, method: "CASH", reason: "Dashboard check" });
    const refunded = await overview();
    assert.equal(refunded.refundedThisMonth, before.refundedThisMonth + 100);
    assert.equal(refunded.netCollectedThisMonth, Math.round((before.netCollectedThisMonth - 100) * 100) / 100);
    const month = await thisMonth();
    assert.equal(month.refunded, monthBefore.refunded + 100);
    assert.equal(month.received, month.amount);
    assert.equal(month.net, Math.round((month.received - month.refunded) * 100) / 100);
    const { byClass } = (await get("/api/v1/reports/dashboards/fees")).data;
    assert.ok(byClass.every(row => row.netCollected === row.collected));
  });

  it("shows what was refunded from each receipt in the collections export", async () => {
    const csv = (
      await request("GET", `/api/v1/reports/exports/fee-collections?format=csv&from=${today}&to=${today}`, {
        as: h.tokens.accountant
      })
    ).buffer.toString();
    const [header, ...rows] = csv.split("\r\n");
    const columns = header.replace(/^\uFEFF/, "").split(",");
    const refunded = columns.indexOf("Refunded since");
    assert.ok(refunded > columns.indexOf("Amount"));
    const row = rows.find(r => r.includes(c.third.receiptNumber)).split(",");
    assert.equal(Number(row[refunded]), 100);
  });
});
