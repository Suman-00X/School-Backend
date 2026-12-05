import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { feeHeadService } from "../../fee-heads/index.js";
import { financePostings } from "../../ledger/index.js";
import { nextInvoiceNumber } from "../../shared/utils/codes.util.js";
import { statusFor } from "../../shared/utils/invoiceMath.util.js";
import { invoiceRepository } from "../repositories/invoice.repository.js";

/* Invoices that are not a fee structure's installment (AUD-031, AUD-032): ad hoc charges,
   opening balances and arrears. Lines carry their own amounts (no concessions); the books
   follow the line types (financePostings: fee income, opening balance equity, or the same
   student's receivable for carried dues). */

/* The fee head previous dues and opening balances are listed under on statements and reports */
export const previousDuesHead = (ctx, { dbc } = {}) =>
  feeHeadService.ensure(
    ctx,
    {
      code: "PREV-DUES",
      name: "Previous dues",
      description: "Dues brought forward from an earlier year or from the school's old system"
    },
    { dbc }
  );

/* Insert one invoice with its lines and post it (inside the caller's transaction).
   lines: [{ feeHeadId, description, amount, lineType?, carriedFromInvoiceId? }] */
export const issueStandalone = async (
  ctx,
  { studentId, academicYear, kind, issueDate, dueDate, lines, notes, sourceKey, note },
  { dbc }
) => {
  const totalMinor = lines.reduce((sum, line) => sum + toMinor(line.amount), 0);
  const total = fromMinor(totalMinor);
  const invoice = await invoiceRepository.create(
    ctx.tenantId,
    {
      invoiceNumber: await nextInvoiceNumber(ctx.tenantId, academicYear.startDate, { dbc }),
      kind,
      studentId,
      academicYearId: academicYear.id,
      issueDate,
      dueDate,
      subtotal: total,
      discount: 0,
      total,
      status: statusFor(total, 0),
      notes,
      sourceKey
    },
    { dbc }
  );
  const rows = lines.map(line => ({
    feeHeadId: line.feeHeadId,
    description: line.description,
    lineType: line.lineType ?? "FEE",
    carriedFromInvoiceId: line.carriedFromInvoiceId ?? null,
    amount: line.amount,
    discount: 0,
    netAmount: line.amount,
    concessions: []
  }));
  await invoiceRepository.insertLines(ctx.tenantId, invoice.id, rows, { dbc });
  await financePostings.syncInvoice(ctx, { invoice, lines: rows, kind: "issued", note }, { dbc });
  return invoice;
};
