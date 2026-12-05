import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, todayIn } from "../../src/common/utils/date.util.js";
import { h, world, request, get, post } from "../helpers/harness.js";
import { pdfText } from "../helpers/pdf.js";

/* AUD-032: what the fee engine bills besides a class's structure. Ad hoc charges for one
   student or a set, transport and hostel from their assignments, opening balances and
   arrears carried into the next year; and the books still agree with the invoices. */

const F = "/api/v1/finance";
const today = todayIn("Asia/Kolkata");
const scalar = async (query, params = []) => Number((await h.pool.query(query, params)).rows[0].value ?? 0);

/* The general ledger's receivables against the open invoices, per student */
export const receivablesMismatches = async () =>
  (
    await h.pool.query(
      `WITH ledger AS (
         SELECT l.student_id, sum(l.debit - l.credit) AS amount FROM journal_lines l
         JOIN ledger_accounts a ON a.id = l.account_id
         WHERE l.tenant_id = $1 AND a.system_key = 'RECEIVABLES' GROUP BY l.student_id),
       books AS (
         SELECT student_id, sum(balance) AS amount FROM invoices
         WHERE tenant_id = $1 AND is_active AND status IN ('ISSUED', 'PARTIALLY_PAID') GROUP BY student_id)
       SELECT coalesce(ledger.student_id, books.student_id) AS student_id, ledger.amount AS ledger, books.amount AS books
       FROM ledger FULL JOIN books ON books.student_id = ledger.student_id
       WHERE coalesce(ledger.amount, 0) <> coalesce(books.amount, 0)`,
      [h.tenant.id]
    )
  ).rows;

describe("fee billing: ad hoc charges (AUD-032)", () => {
  it("bills one student or a chosen set with fee heads, amounts and a due date", async () => {
    world.uniformHead = (await post(`${F}/fee-heads`, { name: "Uniform", code: "UNIFORM" })).data;
    world.fineHead = (await post(`${F}/fee-heads`, { name: "Fine", code: "FINE" })).data;
    const dueDate = addDays(today, 10);
    const res = await post(
      `${F}/invoices`,
      {
        studentIds: [world.s1.id, world.s2.id],
        dueDate,
        lines: [
          { feeHeadId: world.uniformHead.id, amount: 1200 },
          { feeHeadId: world.fineHead.id, description: "Library book damaged", amount: 150.5 }
        ],
        notes: "Winter uniform"
      },
      { as: h.tokens.accountant }
    );
    assert.equal(res.message, "2 invoice(s) issued");
    assert.equal(res.data.created, 2);
    assert.equal(res.data.invoices[0].total, 1350.5);
    world.adHocInvoice = res.data.invoices.find(i => i.studentId === world.s1.id);

    const invoice = (await get(`${F}/invoices/${world.adHocInvoice.id}`)).data;
    assert.equal(invoice.kind, "AD_HOC");
    assert.equal(invoice.feeStructureId, null);
    assert.equal(invoice.dueDate, dueDate);
    assert.deepEqual(invoice.lines.map(l => [l.description, l.amount, l.lineType]).sort(), [
      ["Library book damaged", 150.5, "FEE"],
      ["Uniform", 1200, "FEE"]
    ]);

    /* Posted like any invoice: Dr receivables / Cr each head's income */
    const income = await scalar(
      `SELECT coalesce(sum(l.credit), 0) AS value FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.source_id = $1 AND a.name LIKE '%Uniform%'`,
      [world.adHocInvoice.id]
    );
    assert.equal(income, 1200);
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("checks who may charge, the students, heads and dates", async () => {
    const body = {
      studentIds: [world.s1.id],
      dueDate: addDays(today, 5),
      lines: [{ feeHeadId: world.uniformHead.id, amount: 10 }]
    };
    assert.equal((await request("POST", `${F}/invoices`, { as: h.tokens.office, body })).status, 403);
    const early = await request("POST", `${F}/invoices`, { body: { ...body, dueDate: addDays(today, -1) } });
    assert.equal(early.status, 422);
    assert.equal(early.body.message, "dueDate cannot be before the issue date");
    const head = await request("POST", `${F}/invoices`, {
      body: { ...body, lines: [{ feeHeadId: world.s1.id, amount: 10 }] }
    });
    assert.equal(head.status, 422);
    const cents = await request("POST", `${F}/invoices`, {
      body: { ...body, lines: [{ feeHeadId: world.uniformHead.id, amount: 10.555 }] }
    });
    assert.equal(cents.status, 400);
  });

  it("shows the charges to the family, in the lists and on the receipt as their own lines", async () => {
    const statement = (await get(`/api/v1/me/students/${world.s1.id}/fees`, { as: h.tokens.mother })).data;
    assert.ok(statement.invoices.some(i => i.id === world.adHocInvoice.id && i.kind === "AD_HOC"));

    const listed = await get(`${F}/invoices?kind=AD_HOC&studentId=${world.s1.id}`);
    assert.deepEqual(
      listed.data.map(i => i.id),
      [world.adHocInvoice.id]
    );

    const paid = await post(
      `${F}/invoices/${world.adHocInvoice.id}/payments`,
      { amount: 1350.5, method: "CASH" },
      { as: h.tokens.office }
    );
    assert.equal(paid.data.invoice.status, "PAID");
    const receipt = await request("GET", `${F}/payments/${paid.data.id}/receipt`);
    const text = pdfText(receipt.buffer);
    assert.match(text, /\(Charges,\s*due /);
    assert.doesNotMatch(text, /Installment plan/);
    assert.match(text, /Uniform/);
    assert.match(text, /Library book damaged/);
  });
});
