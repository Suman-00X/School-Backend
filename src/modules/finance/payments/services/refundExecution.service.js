/* Refund execution: splitting a refund over credit and invoice, moving the money under the payment's
   lock, the gateway round trip, approval on request, reversal of a failed refund, numbering and locking */
import { ROLES } from "../../../../common/auth/roles.js";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { paymentGateway } from "../../../../common/payments/gateway.js";
import { schoolFormat, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { creditService } from "../../credits/index.js";
import { invoiceService } from "../../invoices/index.js";
import { financePostings } from "../../ledger/index.js";
import { paymentSettingsService } from "../../payment-settings/index.js";
import { financeSettingsService } from "../../settings/index.js";
import { nextRefundNumber } from "../../shared/utils/codes.util.js";
import { paymentRefundRepository as refunds } from "../repositories/paymentRefund.repository.js";
import { approvalOf, coverable, refundableOf, refundLabel } from "../utils/refund.util.js";

/* The refund service reaches the invoices entry through here: a second import of it from this
   submodule would add an import cycle inside finance (npm run check:cycles counts them) */
export { invoiceService };

/* Split a refund over the payment's leftover credit (first) and what it paid on its
   invoice. -> { fromCredit, fromInvoice, unallocated } in paise */
export const allocate = async (ctx, tx, payment, invoice, amountMinor) => {
  const taken = await refunds.takenSoFar(ctx.tenantId, payment.id, { dbc: tx });
  const creditOfPayment = toMinor(payment.excessAmount) - taken.fromCredit;
  const creditAvailable = toMinor(await creditService.balance(ctx, payment.studentId, { dbc: tx }));
  const fromCredit = Math.max(0, Math.min(amountMinor, creditOfPayment, creditAvailable));
  const paidOnInvoice = toMinor(payment.amount) - toMinor(payment.excessAmount) - taken.fromInvoice;
  const fromInvoice = Math.max(0, Math.min(amountMinor - fromCredit, paidOnInvoice, toMinor(invoice.amountPaid)));
  return { fromCredit, fromInvoice, unallocated: amountMinor - fromCredit - fromInvoice };
};

/* Move the money: off the invoice and the credit, onto the payment's refunded total */
export const applyEffects = async (ctx, tx, { payment, invoice, refundNumber, amountMinor, split }) => {
  if (split.fromCredit > 0) {
    const remaining = await creditService.takeForRefund(
      ctx,
      { studentId: payment.studentId, paymentId: payment.id, amount: fromMinor(split.fromCredit), notes: refundNumber },
      { dbc: tx }
    );
    /* The credit was spent by a concurrent request after it was read: retry */
    if (remaining === null) throw conflict("The student's credit changed while refunding. Please try again.");
  }
  if (split.fromInvoice > 0)
    await invoiceService.removePayment(ctx.tenantId, invoice, fromMinor(split.fromInvoice), { dbc: tx });
  await refunds.addToPayment(ctx.tenantId, payment.id, fromMinor(amountMinor), { dbc: tx });
};

/* Execute an approved request, under its payment's row lock: re-check what can still go
   back (other refunds, a dashboard refund or spent credit may have changed it since the
   request), move the money, post it to the ledger. A refund through the gateway (ORIGINAL)
   only becomes SUBMITTING here, with its approval: the gateway is never called while rows
   are locked. submitToGateway() asks it after the commit and records its answer. */
export const execute = async (ctx, tx, { refund, payment }, approval) => {
  if (!payment) return executeCredit(ctx, tx, refund, approval);
  if (payment.status !== "SUCCEEDED") throw unprocessable("Only a successful payment can be refunded");
  const amountMinor = toMinor(refund.amount);
  /* Others approved and waiting for the gateway's answer are set aside too */
  const refundableMinor =
    refundableOf(payment) -
    (await refunds.awaitingApproval(ctx.tenantId, payment.id, { dbc: tx, statuses: ["SUBMITTING"] }));
  if (amountMinor > refundableMinor) {
    const { money } = await schoolFormat(ctx.tenantId);
    throw unprocessable(
      (refundableMinor > 0
        ? `Only ${money(fromMinor(refundableMinor))} of payment ${payment.receiptNumber} can still be refunded`
        : `Payment ${payment.receiptNumber} has already been refunded in full`) +
        "; reject this request and request again if needed"
    );
  }
  const invoice = await invoiceService.lockForUpdate(ctx.tenantId, payment.invoiceId, { dbc: tx });
  const split = await allocate(ctx, tx, payment, invoice, amountMinor);
  coverable(split, amountMinor, (await schoolFormat(ctx.tenantId)).money);
  const now = new Date();
  if (refund.method === "ORIGINAL") {
    return refunds.update(
      ctx.tenantId,
      refund.id,
      {
        status: "SUBMITTING",
        fromInvoice: fromMinor(split.fromInvoice),
        fromCredit: fromMinor(split.fromCredit),
        unallocated: 0,
        gatewayProvider: paymentGateway().name,
        gatewayError: null,
        ...approvalOf(ctx, approval, now)
      },
      { dbc: tx }
    );
  }
  /* Numbered now, so rejected requests leave no gaps */
  const refundNumber = await refundNumberFor(ctx, invoice, tx);
  const executed = await refunds.update(
    ctx.tenantId,
    refund.id,
    {
      status: "PROCESSED",
      refundNumber,
      fromInvoice: fromMinor(split.fromInvoice),
      fromCredit: fromMinor(split.fromCredit),
      unallocated: 0,
      ...approvalOf(ctx, approval, now),
      processedAt: now
    },
    { dbc: tx }
  );
  await applyEffects(ctx, tx, { payment, invoice, refundNumber, amountMinor, split });
  await financePostings.refundExecuted(ctx, { refund: executed, receiptNumber: payment.receiptNumber }, { dbc: tx });
  return executed;
};

/* The gateway accepted a SUBMITTING refund (its answer, a webhook, or the reconciliation
   job): number it, move the money and book it, under the payment's lock, once. The money
   has left, so all of it is booked: any part the payment's credit and invoice no longer cover
   (spent meanwhile) is kept as `unallocated` for the accountant (needsReview).
   -> { refund, fresh } (fresh: false when it was already recorded) */
export const settleSubmittedIn = async (ctx, tx, refundId, { provider, gatewayRefundId, status }) => {
  const found = await refunds.findById(ctx.tenantId, refundId, { dbc: tx });
  const payment = found && (await refunds.lockPayment(ctx.tenantId, found.paymentId, { dbc: tx }));
  const refund = payment && (await refunds.lockSubmitting(ctx.tenantId, payment.id, refundId, { dbc: tx }));
  if (!refund) return { refund: found, fresh: false };
  const amountMinor = toMinor(refund.amount);
  const invoice = await invoiceService.lockForUpdate(ctx.tenantId, payment.invoiceId, { dbc: tx });
  const split = await allocate(ctx, tx, payment, invoice, amountMinor);
  if (split.unallocated > 0) {
    logger.warn(
      { tenantId: ctx.tenantId, refundId, unallocated: split.unallocated },
      "Gateway refund larger than the books can cover"
    );
  }
  const refundNumber = await refundNumberFor(ctx, invoice, tx);
  const now = new Date();
  const executed = await refunds.update(
    ctx.tenantId,
    refund.id,
    {
      status,
      refundNumber,
      fromInvoice: fromMinor(split.fromInvoice),
      fromCredit: fromMinor(split.fromCredit),
      unallocated: fromMinor(split.unallocated),
      gatewayProvider: provider,
      gatewayRefundId,
      gatewayError: null,
      processedAt: status === "PROCESSED" ? now : null
    },
    { dbc: tx }
  );
  await applyEffects(ctx, tx, { payment, invoice, refundNumber, amountMinor, split });
  await financePostings.refundExecuted(ctx, { refund: executed, receiptNumber: payment.receiptNumber }, { dbc: tx });
  return { refund: executed, fresh: true };
};

/* The gateway refused a SUBMITTING refund (nothing was paid): it waits for approval again,
   with the gateway's reason. Nothing was booked, so nothing is reversed. */
export const refuseSubmittedIn = async (ctx, tx, refundId, reason) => {
  const found = await refunds.findById(ctx.tenantId, refundId, { dbc: tx });
  const payment = found && (await refunds.lockPayment(ctx.tenantId, found.paymentId, { dbc: tx }));
  const refund = payment && (await refunds.lockSubmitting(ctx.tenantId, payment.id, refundId, { dbc: tx }));
  if (!refund) return found;
  return refunds.update(
    ctx.tenantId,
    refund.id,
    {
      status: "REQUESTED",
      approvedBy: null,
      approvedAt: null,
      autoApproved: false,
      gatewayError: reason
    },
    { dbc: tx }
  );
};

/* Ask the gateway to pay a SUBMITTING refund out, outside any transaction (with its timeout,
   and the refund's id as idempotency key, so asking again never pays twice), then record the
   answer. -> the refund, settled (PROCESSED / PENDING) or still SUBMITTING when the answer
   is unknown (timeout, gateway error: the webhook or the reconciliation job records it).
   A refusal puts the request back to waiting for approval and throws 422. */
export const submitToGateway = async (ctx, refund) => {
  const { payment } = await refunds.findById(ctx.tenantId, refund.id, {
    with: { payment: { columns: { gatewayPaymentId: true } } }
  });
  const gateway = paymentGateway();
  let answer;
  try {
    answer = await gateway.refund(await paymentSettingsService.credentialsFor(ctx), {
      paymentId: payment.gatewayPaymentId,
      amountMinor: toMinor(refund.amount),
      notes: { refundId: refund.id, reason: refund.reason ?? "" },
      idempotencyKey: refund.id
    });
  } catch (error) {
    if (!error.refused) {
      logger.warn({ err: error, refundId: refund.id }, "No answer from the gateway to a refund; left SUBMITTING");
      return refunds.findById(ctx.tenantId, refund.id);
    }
    answer = { status: "FAILED", message: error.gatewayMessage };
  }
  if (answer.status === "FAILED") {
    const reason = `The payment gateway did not accept the refund${answer.message ? `: ${answer.message}` : ""}`;
    logger.warn({ refundId: refund.id, reason }, "Gateway refused a refund");
    await transaction(tx => refuseSubmittedIn(ctx, tx, refund.id, reason));
    throw unprocessable(
      `${reason}. Nothing was paid back; the request waits for approval (approve it to try again, or reject it)`
    );
  }
  const { refund: settled, fresh } = await transaction(tx =>
    settleSubmittedIn(ctx, tx, refund.id, {
      provider: gateway.name,
      gatewayRefundId: answer.refundId,
      status: answer.status
    })
  );
  return fresh || settled.status !== "SUBMITTING" ? settled : refunds.findById(ctx.tenantId, refund.id);
};

/* Execute an approved refund of a student's credit (no payment): take it off the credit,
   number it, post it. The credit may have been used since the request. */
const executeCredit = async (ctx, tx, refund, approval) => {
  await refunds.lockStudentCredit(ctx.tenantId, refund.studentId, { dbc: tx });
  const refundNumber = await refundNumberFor(ctx, null, tx);
  const remaining = await creditService.takeForRefund(
    ctx,
    { studentId: refund.studentId, paymentId: null, amount: refund.amount, notes: refundNumber },
    { dbc: tx }
  );
  if (remaining === null) {
    const left = await creditService.balance(ctx, refund.studentId, { dbc: tx });
    const { money } = await schoolFormat(ctx.tenantId);
    throw unprocessable(
      `Only ${money(left)} of the student's credit is left; reject this request and request again if needed`
    );
  }
  const now = new Date();
  const executed = await refunds.update(
    ctx.tenantId,
    refund.id,
    { status: "PROCESSED", refundNumber, ...approvalOf(ctx, approval, now), processedAt: now },
    { dbc: tx }
  );
  await financePostings.refundExecuted(ctx, { refund: executed, receiptNumber: null }, { dbc: tx });
  return executed;
};

/* Is a new request approved at once? An administrator's refund needs nobody's approval
   (approved by them). An accountant's needs an administrator, unless it is within the
   school's approval limit, which counts everything it already let through on the same
   payment (or credit), so a refund cannot be split to avoid approval.
   -> { autoApproved } to execute now, or null to wait for an administrator */
const approvalOnRequest = async (ctx, tx, { paymentId, studentId, amountMinor }) => {
  if (ctx.role === ROLES.ADMIN) return { autoApproved: false };
  const limitMinor = toMinor(await financeSettingsService.refundApprovalLimit(ctx, { dbc: tx }));
  if (limitMinor <= 0) return null;
  const soFar = await refunds.autoApprovedSoFar(ctx.tenantId, { paymentId, studentId }, { dbc: tx });
  return soFar + amountMinor <= limitMinor ? { autoApproved: true } : null;
};

/* Execute a new request now, or leave it waiting */
export const settleRequest = async (ctx, tx, { refund, payment, amountMinor }) => {
  const approval = await approvalOnRequest(ctx, tx, {
    paymentId: payment?.id,
    studentId: refund.studentId,
    amountMinor
  });
  return approval ? execute(ctx, tx, { refund, payment }, approval) : refund;
};

/* A failed gateway refund: put everything back (any part the invoice no longer needs becomes credit) */
export const reverse = async (ctx, tx, refund) => {
  const invoice = await invoiceService.lockForUpdate(ctx.tenantId, refund.invoiceId, { dbc: tx });
  const backOnInvoice = Math.min(toMinor(refund.fromInvoice), Math.max(0, toMinor(invoice.balance)));
  if (backOnInvoice > 0)
    await invoiceService.applyPayment(ctx.tenantId, invoice, fromMinor(backOnInvoice), { dbc: tx });
  const toCredit = toMinor(refund.fromCredit) + toMinor(refund.fromInvoice) - backOnInvoice;
  if (toCredit > 0) {
    await creditService.restoreFromFailedRefund(
      ctx,
      {
        studentId: refund.studentId,
        paymentId: refund.paymentId,
        amount: fromMinor(toCredit),
        notes: `${refund.refundNumber} failed`
      },
      { dbc: tx }
    );
  }
  await refunds.addToPayment(ctx.tenantId, refund.paymentId, -Number(refund.amount), { dbc: tx });
  await financePostings.refundFailed(
    ctx,
    { refund, backOnInvoiceMinor: backOnInvoice, toCreditMinor: toCredit },
    { dbc: tx }
  );
  return refunds.update(ctx.tenantId, refund.id, { status: "FAILED", failedAt: new Date() }, { dbc: tx });
};

/* Numbered by the invoice's academic year; a credit refund by the current year (or today) */
export const refundNumberFor = async (ctx, invoice, tx) => {
  const year = invoice
    ? await academicYearService.findById(ctx, invoice.academicYearId)
    : await academicYearService.findCurrent(ctx);
  return nextRefundNumber(ctx.tenantId, year?.startDate ?? (await tenantToday(ctx.tenantId)), { dbc: tx });
};

/* A request and its payment, both locked (payment first, as every refund path does; a
   credit refund locks the student's credit instead) */
export const lockRequest = async (ctx, refundId, tx) => {
  const found = await refunds.findById(ctx.tenantId, refundId, { dbc: tx });
  if (!found) throw notFound("Refund");
  const payment = found.paymentId ? await refunds.lockPayment(ctx.tenantId, found.paymentId, { dbc: tx }) : null;
  if (!found.paymentId) await refunds.lockStudentCredit(ctx.tenantId, found.studentId, { dbc: tx });
  const refund = await refunds.lockById(ctx.tenantId, refundId, { dbc: tx });
  if (refund.status !== "REQUESTED") {
    const { money } = await schoolFormat(ctx.tenantId);
    throw conflict(
      refund.status === "REJECTED"
        ? `${refundLabel(refund, money)} was rejected`
        : refund.status === "SUBMITTING"
          ? `${refundLabel(refund, money)} was already approved and is waiting for the payment gateway's answer`
          : `${refundLabel(refund, money)} was already approved (${refund.status.toLowerCase()})`
    );
  }
  return { refund, payment };
};
