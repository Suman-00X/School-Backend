/* Refund rules without side effects: amounts, the refund method, approval fields, labels and the detail columns */
import { unprocessable } from "../../../../common/http/errors.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { formatMoney } from "../../../../common/utils/format.util.js";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* How a refund is named in messages: its number once executed, else what it is. money: the
   school's (format.money, D-90) */
export const refundLabel = (refund, money = formatMoney) =>
  refund.refundNumber
    ? `Refund ${refund.refundNumber}`
    : `The refund request of ${money(refund.amount)}${refund.paymentId ? "" : " from the student's credit"}`;

const person = { columns: { id: true, firstName: true, lastName: true, role: true } };

export const withDetails = {
  payment: {
    columns: {
      id: true,
      receiptNumber: true,
      method: true,
      amount: true,
      refundedAmount: true,
      paidAt: true,
      reference: true
    }
  },
  invoice: { columns: { id: true, invoiceNumber: true, total: true, amountPaid: true, balance: true, status: true } },
  student: {
    columns: { id: true, studentCode: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  },
  requester: person,
  approver: person,
  rejecter: person
};

export const refundableOf = payment => toMinor(payment.amount) - toMinor(payment.refundedAmount);

/* How the money goes back: through the gateway (ORIGINAL, the default for online payments) or by hand */
export const methodFor = (payment, method) => {
  const online = payment.method === "ONLINE";
  const how = method ?? (online ? "ORIGINAL" : null);
  if (!how) throw unprocessable("method is required: how is the money paid back (CASH, BANK_TRANSFER…)?");
  if (how === "ORIGINAL" && !online)
    throw unprocessable("ORIGINAL is only for online payments; choose how it is paid back");
  return how;
};

/* money: the school's (format.money, D-90) */
export const coverable = (split, amountMinor, money) => {
  if (split.unallocated > 0) {
    throw unprocessable(
      `Only ${money(fromMinor(amountMinor - split.unallocated))} can be refunded now: the rest of this payment's credit was already used on other invoices`
    );
  }
};

export const approvalOf = (ctx, approval, now) => ({
  approvedBy: ctx.userId,
  approvedAt: now,
  autoApproved: Boolean(approval?.autoApproved)
});
