/* Checks and numbering for counter payments: receipt numbers, the payment date, likely duplicates, whether a payment can be voided */
import { ROLES } from "../../../../common/auth/roles.js";
import { AppError, ERROR_CODES, conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { toMinor } from "../../../../common/money/money.js";
import { getTenant, schoolFormat, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays, noonIn } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { financeSettingsService } from "../../settings/index.js";
import { nextReceiptNumber } from "../../shared/utils/codes.util.js";
import { paymentRepository } from "../repositories/payment.repository.js";
import { paymentRefundRepository } from "../repositories/paymentRefund.repository.js";
import { plural } from "../../../../common/utils/format.util.js";

export const receiptNumberFor = async (tenantId, invoice, dbc) => {
  const year = await academicYearService.findById({ tenantId }, invoice.academicYearId, { dbc });
  return nextReceiptNumber(tenantId, year.startDate, { dbc });
};

/* The date of a counter payment, at the school: today by default; never in the future, never
   before its invoice was issued, and at most the finance settings' paymentBackdateDays back,
   unless an administrator gives a reason (kept on the payment and in the activity log).
   -> { paidAt (now for today, noon of the day for an earlier date), backdateReason } */
export const counterPaymentDate = async (ctx, tx, invoice, { paidAt, backdateReason }) => {
  const today = await tenantToday(ctx.tenantId);
  const day = paidAt ?? today;
  if (day > today) throw unprocessable(`The payment date cannot be in the future (it is ${today} at the school)`);
  if (day < invoice.issueDate) {
    throw unprocessable(
      `The payment date cannot be before ${invoice.invoiceNumber} was issued on ${invoice.issueDate}`
    );
  }
  const days = await financeSettingsService.paymentBackdateDays(ctx, { dbc: tx });
  const earliest = addDays(today, -days);
  if (day < earliest) {
    if (ctx.role !== ROLES.ADMIN) {
      throw unprocessable(
        `A payment can be dated at most ${plural(days, "day")} back (${earliest} or later); an administrator can record an older date with a reason`
      );
    }
    if (!backdateReason) throw unprocessable(`${day} is more than ${plural(days, "day")} back: give a backdateReason`);
  }
  if (day === today) return { paidAt: new Date(), backdateReason: null };
  const timezone = (await getTenant(ctx.tenantId))?.timezone ?? "UTC";
  return { paidAt: noonIn(timezone, day), backdateReason: day < earliest ? backdateReason : null };
};

/* A counter payment that repeats one already recorded is refused unless the caller confirms
   it (confirmDuplicate): the same non-cash instrument (cheque, UPI, card or bank reference)
   on the same invoice at any time, or the same method, amount and reference (none for cash)
   on the same invoice within this many minutes. One cheque for two siblings' invoices is
   two invoices, so it is not a duplicate. */
export const DUPLICATE_WINDOW_MINUTES = 10;

export const refuseLikelyDuplicate = async (ctx, tx, invoice, { amount, method, reference }) => {
  const earlier = await paymentRepository.findLikelyDuplicate(
    ctx.tenantId,
    {
      invoiceId: invoice.id,
      method,
      reference: reference ?? null,
      amount,
      since: new Date(Date.now() - DUPLICATE_WINDOW_MINUTES * 60_000)
    },
    { dbc: tx }
  );
  if (!earlier) return;
  const { money } = await schoolFormat(ctx.tenantId);
  const minutes = Math.max(0, Math.round((Date.now() - new Date(earlier.createdAt).getTime()) / 60_000));
  const what =
    method !== "CASH" && reference
      ? `${method} ${reference} is already recorded on ${invoice.invoiceNumber}`
      : `A ${method} payment of ${money(amount)} was recorded on ${invoice.invoiceNumber} ${minutes ? `${plural(minutes, "minute")} ago` : "just now"}`;
  throw new AppError(
    409,
    ERROR_CODES.CONFLICT,
    `Possible duplicate: ${what} (receipt ${earlier.receiptNumber}). If this really is another payment, record it again with confirmDuplicate`,
    /* For a client to offer "record it anyway": the field to set, and the earlier payment */
    [
      {
        field: "confirmDuplicate",
        message: `looks like receipt ${earlier.receiptNumber}; set it to record this payment anyway`,
        duplicateOf: {
          id: earlier.id,
          receiptNumber: earlier.receiptNumber,
          amount: earlier.amount,
          method: earlier.method,
          reference: earlier.reference,
          paidAt: earlier.paidAt,
          createdAt: earlier.createdAt
        }
      }
    ]
  );
};

/* Void (a counter payment recorded by mistake) versus refund (money that was received and
   goes back): only a successful counter payment, nothing refunded or waiting to be refunded
   from it. Online payments are refunded through the gateway, which holds the money. */
export const assertVoidable = async (ctx, tx, payment) => {
  if (!payment) throw notFound("Payment");
  if (payment.status === "VOIDED") throw conflict(`Receipt ${payment.receiptNumber} was already voided`);
  if (payment.status !== "SUCCEEDED") throw unprocessable("Only a successful payment can be voided");
  if (payment.method === "ONLINE") {
    throw unprocessable(
      `Receipt ${payment.receiptNumber} is an online payment: the payment gateway holds the money, so refund it instead of voiding it`
    );
  }
  if (toMinor(payment.refundedAmount) > 0 || toMinor(payment.excessAmount) > 0) {
    throw unprocessable(
      `Receipt ${payment.receiptNumber} has refunds or left credit for the student; a payment whose money has moved on cannot be voided`
    );
  }
  if ((await paymentRefundRepository.awaitingApproval(ctx.tenantId, payment.id, { dbc: tx })) > 0) {
    throw unprocessable(
      `A refund request on receipt ${payment.receiptNumber} is waiting for approval; reject it before voiding the payment`
    );
  }
};
