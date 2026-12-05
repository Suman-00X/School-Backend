import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, get, patch, post, request, tokenFor } from "../helpers/harness.js";
import { addDays, todayIn } from "../../src/common/utils/date.util.js";

/* AR-CQF-1 (data minimisation, DPDP): what families and borrowers get on the self-service
   routes leaves out staff-side fields. The staff-only columns are filled in first, so a field
   that leaked would be seen here: the family fee statement and invoice (/me/students/…), the
   family's payment confirmation, and /library/my-loans, its renewal and /library/my-fines. */

const F = "/api/v1/finance";
const L = "/api/v1/library";
const today = () => todayIn("Asia/Kolkata");

/* Keys found anywhere in a JSON value, with their paths */
const keysIn = (value, path = "$", found = []) => {
  if (Array.isArray(value)) value.forEach((v, i) => keysIn(v, `${path}[${i}]`, found));
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      found.push({ key, path: `${path}.${key}` });
      keysIn(v, `${path}.${key}`, found);
    }
  }
  return found;
};

const assertNone = (value, keys, what) => {
  const leaked = keysIn(value).filter(({ key }) => keys.includes(key));
  assert.deepEqual(
    leaked.map(l => l.path),
    [],
    `${what} must not send ${keys.join(", ")}`
  );
};

/* Anywhere in a family fee answer */
const FINANCE_STAFF_FIELDS = [
  "receivedBy",
  "receivedByName",
  "voidedBy",
  "voidedByName",
  "voidReason",
  "reviewReason",
  "backdateReason",
  "gatewayProvider",
  "gatewayOrderId",
  "gatewayPaymentId",
  "gatewayRefundId",
  "gatewayError",
  "requestedBy",
  "approvedBy",
  "rejectedBy",
  "rejectionReason",
  "requester",
  "approver",
  "rejecter",
  "unallocated",
  "autoApproved",
  "lateFeeWaivedBy",
  "waivedBy",
  "waivedByName",
  "createdBy",
  "sourceKey",
  "tenantId"
];
/* On payments, refunds and credit lines (an invoice's own notes are printed on it) */
const RECORD_STAFF_FIELDS = ["notes", "reason"];

const LIBRARY_STAFF_FIELDS = [
  "returnNotes",
  "backdateReason",
  "blockOverrideReason",
  "issuedBy",
  "returnedTo",
  "receivedBy",
  "waivedBy",
  "createdBy",
  "ruleId",
  "tenantId"
];

const t = {};

describe("family views leave out staff-side fields (AR-CQF-1)", () => {
  it("fills in the staff-side fields of a family's invoice, payment and refunds", async () => {
    const head = (await post(`${F}/fee-heads`, { name: "Family view test", code: "FVTEST" })).data;
    const charged = await post(`${F}/invoices`, {
      studentIds: [world.s1.id],
      dueDate: addDays(today(), 10),
      lines: [{ feeHeadId: head.id, amount: 500 }],
      notes: "Printed on the invoice"
    });
    t.invoiceId = charged.data.invoices[0].id;
    t.payment = (
      await post(
        `${F}/invoices/${t.invoiceId}/payments`,
        { amount: 300, method: "CASH", notes: "Counted twice at the counter; staff note" },
        { as: h.tokens.office }
      )
    ).data;
    t.refund = (
      await post(`${F}/payments/${t.payment.id}/refunds`, { amount: 50, method: "CASH", reason: "Staff reason" })
    ).data;
    t.failed = (
      await post(`${F}/payments/${t.payment.id}/refunds`, { amount: 20, method: "CASH", reason: "Second" })
    ).data;

    /* Columns other flows fill in (gateway, review, back-dating, a late-fee waiver, a refund
       the gateway refused) */
    await h.pool.query(
      `UPDATE payments SET review_reason = 'Amount differs', backdate_reason = 'Register entry',
              gateway_provider = 'razorpay', gateway_order_id = 'order_x', gateway_payment_id = 'pay_x'
        WHERE id = $1`,
      [t.payment.id]
    );
    await h.pool.query(
      `UPDATE payment_refunds SET status = 'FAILED', failed_at = now(), gateway_refund_id = 'rfnd_x',
              gateway_error = 'BAD_REQUEST_ERROR: insufficient balance in merchant account'
        WHERE id = $1`,
      [t.failed.id]
    );
    await h.pool.query(
      `UPDATE invoices SET late_fee_waived_at = now(), late_fee_waived_by = $2, late_fee_waiver_reason = 'Goodwill'
        WHERE id = $1`,
      [t.invoiceId, h.admin.id]
    );

    /* The staff's statement has them (so this suite would see a leak) */
    const staff = (await get(`${F}/students/${world.s1.id}/statement`)).data;
    const staffPayment = staff.payments.find(p => p.id === t.payment.id);
    assert.equal(staffPayment.receivedBy, world.office.userId);
    assert.equal(staffPayment.notes, "Counted twice at the counter; staff note");
    assert.ok(staff.refunds.some(r => r.gatewayError));
  });

  it("sends a parent and the student the family view of the statement and the invoice", async () => {
    const student = tokenFor(world.s1.userId, "STUDENT");
    for (const as of [h.tokens.mother, student]) {
      const statement = (await get(`/api/v1/me/students/${world.s1.id}/fees`, { as })).data;
      const invoice = (await get(`/api/v1/me/students/${world.s1.id}/invoices/${t.invoiceId}`, { as })).data;
      for (const [what, value] of [
        ["the statement", statement],
        ["the invoice", invoice]
      ]) {
        assertNone(value, FINANCE_STAFF_FIELDS, what);
        for (const list of ["payments", "refunds", "creditEntries", "creditApplications"]) {
          assertNone(value[list] ?? [], RECORD_STAFF_FIELDS, `${what}'s ${list}`);
        }
      }

      /* What a family needs is still there */
      const payment = statement.payments.find(p => p.id === t.payment.id);
      assert.deepEqual(
        [payment.amount, payment.method, payment.status, payment.receiptNumber, payment.statusNote],
        [300, "CASH", "SUCCEEDED", t.payment.receiptNumber, null]
      );
      const failed = statement.refunds.find(r => r.id === t.failed.id);
      assert.deepEqual(
        [failed.status, failed.amount, failed.statusNote],
        ["FAILED", 20, "The refund could not be completed. The school will contact you."]
      );
      assert.equal(statement.refunds.find(r => r.id === t.refund.id).status, "PROCESSED");
      assert.equal(invoice.notes, "Printed on the invoice");
      assert.deepEqual(
        [invoice.lateFeeWaiver.reason, invoice.lines.length, invoice.payments.length],
        ["Goodwill", 1, 1]
      );
      assert.equal(invoice.currency, "INR");
    }
  });

  it("sends a family the family view of an online payment it confirms", async () => {
    /* The school's (mock) gateway keys, as the finance suite saved them (a later suite changes them) */
    const saved = await request("PUT", `${F}/payment-settings`, { body: world.gatewayKeys });
    assert.equal(saved.status, 200, saved.body.message);
    const order = (
      await post(
        `/api/v1/me/students/${world.s1.id}/invoices/${t.invoiceId}/payment-orders`,
        {},
        { as: h.tokens.mother }
      )
    ).data;
    const confirmed = await post(
      "/api/v1/me/payments/confirmations",
      {
        orderId: order.orderId,
        paymentId: "pay_family_view",
        signature: h.modules.gateway.gatewaySignature(world.gatewayKeys.keySecret, `${order.orderId}|pay_family_view`)
      },
      { as: h.tokens.mother },
      200
    );
    assertNone(confirmed.data, [...FINANCE_STAFF_FIELDS, "notes", "student"], "the confirmed payment");
    assert.deepEqual([confirmed.data.status, confirmed.data.invoice.status], ["SUCCEEDED", "PAID"]);
  });

  it("sends borrowers and parents the self-service view of loans, a renewal and the account", async () => {
    const book = (
      await post(`${L}/books`, { title: "Family View Primer", authors: ["A. Writer"] }, { as: h.tokens.librarian })
    ).data;
    const [copy] = (await post(`${L}/books/${book.id}/copies`, { count: 1 }, { as: h.tokens.librarian })).data;
    const loan = (
      await post(
        `${L}/loans`,
        {
          accessionNumber: copy.accessionNumber,
          borrowerUserId: world.s2.userId,
          issuedOn: addDays(today(), -1),
          backdateReason: "Desk was offline",
          overrideReason: "Exam week"
        },
        { as: h.tokens.librarian }
      )
    ).data;
    await h.pool.query(
      "UPDATE library_loans SET return_notes = 'Librarian note', block_override_reason = 'Exam week' WHERE id = $1",
      [loan.id]
    );
    const desk = (await get(`${L}/loans/${loan.id}`, { as: h.tokens.librarian })).data;
    assert.equal(desk.returnNotes, "Librarian note");
    assert.ok(desk.issuedBy);

    /* The child's overdue books from the library suite would refuse the renewal */
    const { blockOnOverdue } = (await get(`${L}/policy`, { as: h.tokens.librarian })).data;
    await patch(`${L}/policy`, { blockOnOverdue: false }, { as: h.tokens.librarian });
    const renewed = await post(`${L}/my-loans/${loan.id}/renewal`, {}, { as: h.tokens.mother }, 200);
    await patch(`${L}/policy`, { blockOnOverdue }, { as: h.tokens.librarian });
    assertNone(renewed.data, LIBRARY_STAFF_FIELDS, "a self-service renewal");
    assert.equal(renewed.data.renewalCount, 1);

    const student2 = tokenFor(world.s2.userId, "STUDENT");
    for (const as of [h.tokens.mother, student2, h.tokens.student1, h.tokens.teacher]) {
      const loans = (await get(`${L}/my-loans?limit=100`, { as })).data;
      assertNone(loans, LIBRARY_STAFF_FIELDS, "my-loans");
      const accounts = (await get(`${L}/my-fines`, { as })).data;
      assertNone(accounts, LIBRARY_STAFF_FIELDS, "my-fines");
    }
    const mine = (await get(`${L}/my-loans?limit=100`, { as: student2 })).data.find(l => l.id === loan.id);
    assert.deepEqual(
      [mine.book.title, mine.copy.accessionNumber, mine.status, mine.renewalCount, mine.borrower.name.length > 0],
      ["Family View Primer", copy.accessionNumber, "ISSUED", 1, true]
    );
  });
});
