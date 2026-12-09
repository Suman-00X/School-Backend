import { and, between, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { claimIdempotencyKey, completeIdempotencyKey } from "../../../../common/http/idempotency.js";
import { logger } from "../../../../common/logging/logger.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { studentService } from "../../../users/students/index.js";
import { creditService } from "../../credits/index.js";
import { financePostings } from "../../ledger/index.js";
import { EXECUTED_REFUND_STATUSES } from "../../shared/constants/finance.constants.js";
import { paymentRefunds } from "../models/paymentRefund.schema.js";
import { paymentRefundRepository as refunds } from "../repositories/paymentRefund.repository.js";
import { coverable, methodFor, refundableOf, UUID, withDetails } from "../utils/refund.util.js";
import {
  allocate,
  applyEffects,
  execute,
  invoiceService,
  lockRequest,
  refundNumberFor,
  refuseSubmittedIn,
  reverse,
  settleRequest,
  settleSubmittedIn,
  submitToGateway
} from "./refundExecution.service.js";
import { afterCreate, afterSettle, announce, notice, REFUND_DECIDED } from "./refundNotices.service.js";

export { refundLabel } from "../utils/refund.util.js";
export { REFUND_DECIDED, REFUND_PROCESSED, REFUND_REQUESTED } from "./refundNotices.service.js";

export const refundService = {
  /* Staff: refund (part of) a successful payment. Online payments go back through the
     school's gateway account (method ORIGINAL); others are paid back by hand and recorded.
     An administrator's refund is executed at once (approved by them). An accountant's is a
     request until an administrator approves it, unless it is within the school's approval
     limit. Requests
     already waiting on the same payment are set aside, so together they never exceed what
     it can refund. With an Idempotency-Key, a repeat returns the first refund. */
  create: async (ctx, paymentId, { amount, method, reason, reference }, { idempotency } = {}) => {
    const { money } = await schoolFormat(ctx.tenantId);
    const refund = await transaction(async tx => {
      const claimed = await claimIdempotencyKey(ctx.tenantId, idempotency, tx);
      if (claimed && !claimed.fresh) return { replayOf: claimed.resourceId };
      const payment = await refunds.lockPayment(ctx.tenantId, paymentId, { dbc: tx });
      if (!payment) throw notFound("Payment");
      if (payment.status !== "SUCCEEDED") throw unprocessable("Only a successful payment can be refunded");

      const refundableMinor = refundableOf(payment);
      if (refundableMinor <= 0) throw conflict(`Payment ${payment.receiptNumber} has already been refunded in full`);
      const waitingMinor = await refunds.awaitingApproval(ctx.tenantId, paymentId, { dbc: tx });
      const availableMinor = refundableMinor - waitingMinor;
      if (availableMinor <= 0) {
        throw conflict(
          `The rest of payment ${payment.receiptNumber} (${money(fromMinor(waitingMinor))}) is already waiting for approval`
        );
      }
      const amountMinor = amount === undefined ? availableMinor : toMinor(amount);
      if (amountMinor > availableMinor) {
        throw unprocessable(
          `At most ${money(fromMinor(availableMinor))} of payment ${payment.receiptNumber} can still be refunded` +
            (waitingMinor > 0 ? ` (${money(fromMinor(waitingMinor))} more is waiting for approval)` : "")
        );
      }
      const how = methodFor(payment, method);

      /* The planned split; the approval recomputes it */
      const invoice = await invoiceService.lockForUpdate(ctx.tenantId, payment.invoiceId, { dbc: tx });
      const split = await allocate(ctx, tx, payment, invoice, amountMinor);
      coverable(split, amountMinor, money);

      const requested = await refunds.create(
        ctx.tenantId,
        {
          paymentId,
          invoiceId: payment.invoiceId,
          studentId: payment.studentId,
          amount: fromMinor(amountMinor),
          fromInvoice: fromMinor(split.fromInvoice),
          fromCredit: fromMinor(split.fromCredit),
          unallocated: 0,
          method: how,
          status: "REQUESTED",
          source: "STAFF",
          reason,
          reference,
          requestedBy: ctx.userId
        },
        { dbc: tx }
      );
      await completeIdempotencyKey(claimed, requested.id, tx);
      return settleRequest(ctx, tx, { refund: requested, payment, amountMinor });
    });
    if (refund.replayOf) return refundService.getById(ctx, refund.replayOf);
    const outcome = refund.status === "SUBMITTING" ? await submitToGateway(ctx, refund) : refund;
    await afterCreate(outcome);
    return refundService.getById(ctx, refund.id);
  },

  /* Staff: pay a student's credit back to the family (cash, cheque, UPI, bank transfer).
     The same procedure as any refund: at once from an administrator; from an accountant a
     request for an administrator (or within the approval limit). Numbered, with a receipt
     and a ledger entry.
     Credit the family keeps stays with the school for later fees. */
  requestCreditRefund: async (ctx, studentId, { amount, method, reason, reference }, { idempotency } = {}) => {
    if (!(await studentService.exists(ctx, studentId))) throw notFound("Student");
    const { money } = await schoolFormat(ctx.tenantId);
    const refund = await transaction(async tx => {
      const claimed = await claimIdempotencyKey(ctx.tenantId, idempotency, tx);
      if (claimed && !claimed.fresh) return { replayOf: claimed.resourceId };
      await refunds.lockStudentCredit(ctx.tenantId, studentId, { dbc: tx });
      const balanceMinor = toMinor(await creditService.balance(ctx, studentId, { dbc: tx }));
      const waitingMinor = await refunds.awaitingCreditApproval(ctx.tenantId, studentId, { dbc: tx });
      const availableMinor = balanceMinor - waitingMinor;
      if (balanceMinor <= 0) throw unprocessable("The student has no credit to pay back");
      if (availableMinor <= 0)
        throw conflict(
          `All of the student's credit (${money(fromMinor(waitingMinor))}) is already waiting for approval`
        );
      const amountMinor = amount === undefined ? availableMinor : toMinor(amount);
      if (amountMinor > availableMinor) {
        throw unprocessable(
          `At most ${money(fromMinor(availableMinor))} of the student's credit can be paid back` +
            (waitingMinor > 0 ? ` (${money(fromMinor(waitingMinor))} more is waiting for approval)` : "")
        );
      }
      const requested = await refunds.create(
        ctx.tenantId,
        {
          paymentId: null,
          invoiceId: null,
          studentId,
          amount: fromMinor(amountMinor),
          fromInvoice: 0,
          fromCredit: fromMinor(amountMinor),
          unallocated: 0,
          method,
          status: "REQUESTED",
          source: "STAFF",
          reason,
          reference,
          requestedBy: ctx.userId
        },
        { dbc: tx }
      );
      await completeIdempotencyKey(claimed, requested.id, tx);
      return settleRequest(ctx, tx, { refund: requested, payment: null, amountMinor });
    });
    if (refund.replayOf) return refundService.getById(ctx, refund.replayOf);
    await afterCreate(refund);
    return refundService.getById(ctx, refund.id);
  },

  /* Administrator: approve a request, which executes it (exactly once, under the payment's lock) */
  approve: async (ctx, refundId) => {
    const approved = await transaction(async tx => execute(ctx, tx, await lockRequest(ctx, refundId, tx)));
    const refund = approved.status === "SUBMITTING" ? await submitToGateway(ctx, approved) : approved;
    if (refund.status !== "SUBMITTING") await publish(REFUND_DECIDED, notice(refund));
    if (refund.status === "PROCESSED") await announce(refund);
    return refundService.getById(ctx, refundId);
  },

  /* Reconciliation (job): ask the gateway again about refunds still SUBMITTING after
     `olderThanMinutes` (same idempotency key: the gateway answers with the refund it made, if
     any) and record the answers. -> { settled, refused, unknown } */
  resubmitStale: async (ctx, { olderThanMinutes = 10 } = {}) => {
    const counts = { settled: 0, refused: 0, unknown: 0 };
    for (const stale of await refunds.submittingSince(ctx.tenantId, new Date(Date.now() - olderThanMinutes * 60_000))) {
      try {
        const refund = await submitToGateway(ctx, stale);
        if (refund.status === "SUBMITTING") counts.unknown++;
        else {
          counts.settled++;
          await afterSettle(refund);
        }
      } catch (error) {
        if (error.status !== 422) throw error;
        counts.refused++;
      }
    }
    return counts;
  },

  /* Administrator: decline a request; no money moves */
  reject: async (ctx, refundId, { reason }) => {
    const refund = await transaction(async tx => {
      const { refund: request } = await lockRequest(ctx, refundId, tx);
      return refunds.update(
        ctx.tenantId,
        request.id,
        { status: "REJECTED", rejectedBy: ctx.userId, rejectedAt: new Date(), rejectionReason: reason },
        { dbc: tx }
      );
    });
    await publish(REFUND_DECIDED, notice(refund));
    return refundService.getById(ctx, refundId);
  },

  /* Webhook: a refund the gateway reports (made here, or in the gateway's dashboard).
     Dashboard refunds already happened, so they are recorded without approval. One made
     here whose answer was lost (still SUBMITTING) comes back with its id as `reference`
     and is recorded as that refund, never as a second one. */
  fromGateway: async (tenantId, provider, { refundId, paymentId, amountMinor, status, reference }) => {
    const ctx = { tenantId, role: "SYSTEM" };
    const outcome = await transaction(async tx => {
      const payment = await refunds.lockPaymentByGatewayId(tenantId, provider, paymentId, { dbc: tx });
      if (!payment) return { handled: false };
      const existing = await refunds.lockByGatewayRefundId(tenantId, provider, refundId, { dbc: tx });

      const submitted =
        !existing &&
        UUID.test(reference ?? "") &&
        (await refunds.lockSubmitting(tenantId, payment.id, reference, { dbc: tx }));
      if (submitted) {
        if (status === "FAILED") {
          await refuseSubmittedIn(ctx, tx, submitted.id, "The payment gateway could not pay the refund out");
          return { handled: true };
        }
        const { refund } = await settleSubmittedIn(ctx, tx, submitted.id, {
          provider,
          gatewayRefundId: refundId,
          status
        });
        return { handled: true, refund, settled: true };
      }

      if (existing) {
        if (status === "FAILED" && EXECUTED_REFUND_STATUSES.includes(existing.status))
          return { handled: true, refund: await reverse(ctx, tx, existing) };
        if (status === "PROCESSED" && existing.status === "PENDING") {
          const refund = await refunds.update(
            tenantId,
            existing.id,
            { status: "PROCESSED", processedAt: new Date() },
            { dbc: tx }
          );
          return { handled: true, refund, announce: true };
        }
        return { handled: true, refund: existing };
      }
      if (status === "FAILED") return { handled: false };

      /* Made outside this system (the gateway's dashboard): record it and move the money */
      const invoice = await invoiceService.lockForUpdate(tenantId, payment.invoiceId, { dbc: tx });
      const split = await allocate(ctx, tx, payment, invoice, amountMinor);
      const refundNumber = await refundNumberFor(ctx, invoice, tx);
      if (split.unallocated > 0) {
        logger.warn(
          { tenantId, refundId, unallocated: split.unallocated },
          "Gateway refund larger than the books can cover"
        );
      }
      const refund = await refunds.create(
        tenantId,
        {
          paymentId: payment.id,
          invoiceId: payment.invoiceId,
          studentId: payment.studentId,
          refundNumber,
          amount: fromMinor(amountMinor),
          fromInvoice: fromMinor(split.fromInvoice),
          fromCredit: fromMinor(split.fromCredit),
          unallocated: fromMinor(split.unallocated),
          method: "ORIGINAL",
          status,
          source: "GATEWAY",
          reason: "Refunded in the payment gateway's dashboard",
          gatewayProvider: provider,
          gatewayRefundId: refundId,
          processedAt: status === "PROCESSED" ? new Date() : null
        },
        { dbc: tx }
      );
      await applyEffects(ctx, tx, { payment, invoice, refundNumber, amountMinor, split });
      await financePostings.refundExecuted(ctx, { refund, receiptNumber: payment.receiptNumber }, { dbc: tx });
      return { handled: true, refund, announce: status === "PROCESSED" };
    });
    if (outcome.settled) await afterSettle(outcome.refund);
    else if (outcome.announce) await announce(outcome.refund);
    return { handled: outcome.handled };
  },

  list: (ctx, { page, limit, studentId, paymentId, status, needsReview, creditOnly, from, to }) =>
    refunds.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        studentId && eq(paymentRefunds.studentId, studentId),
        paymentId && eq(paymentRefunds.paymentId, paymentId),
        creditOnly && isNull(paymentRefunds.paymentId),
        status && eq(paymentRefunds.status, status),
        needsReview && sql`${paymentRefunds.unallocated} > 0`,
        from && to && between(paymentRefunds.createdAt, new Date(from), new Date(`${to}T23:59:59.999Z`))
      ].filter(Boolean)
    }),

  getById: async (ctx, refundId) => {
    const refund = await refunds.findById(ctx.tenantId, refundId, { with: withDetails });
    if (!refund) throw notFound("Refund");
    return refund;
  },

  /* For statements: refunds of the year's invoices, and refunds of the student's credit
     requested in the year (credit has no invoice, so no year of its own) */
  forStatement: (ctx, studentId, { invoiceIds, from, to }) =>
    refunds.findMany(ctx.tenantId, {
      conditions: [
        or(
          invoiceIds.length ? inArray(paymentRefunds.invoiceId, invoiceIds) : sql`false`,
          and(
            isNull(paymentRefunds.paymentId),
            eq(paymentRefunds.studentId, studentId),
            between(paymentRefunds.createdAt, new Date(from), new Date(`${to}T23:59:59.999Z`))
          )
        )
      ]
    }),

  findById: (ctx, refundId) => refunds.findById(ctx.tenantId, refundId, { with: withDetails })
};
