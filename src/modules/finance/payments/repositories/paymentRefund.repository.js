import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { APPROVED_REFUND_STATUSES, EXECUTED_REFUND_STATUSES } from "../../shared/constants/finance.constants.js";
import { payments } from "../models/payment.schema.js";
import { paymentRefunds } from "../models/paymentRefund.schema.js";

const base = createRepository({
  table: paymentRefunds,
  queryKey: "paymentRefunds",
  orderBy: desc(paymentRefunds.createdAt)
});

const lockOne = async (dbc, conditions) => {
  const [row] = await dbc
    .select()
    .from(payments)
    .where(and(...conditions))
    .for("update");
  return row ?? null;
};

export const paymentRefundRepository = {
  ...base,

  /* The payment row is the lock that serialises its refunds (and its settlement) */
  lockPayment: (tenantId, paymentId, { dbc }) => lockOne(dbc, [scoped(payments, tenantId, eq(payments.id, paymentId))]),

  lockPaymentByGatewayId: (tenantId, provider, gatewayPaymentId, { dbc }) =>
    lockOne(dbc, [
      scoped(
        payments,
        tenantId,
        eq(payments.gatewayProvider, provider),
        eq(payments.gatewayPaymentId, gatewayPaymentId)
      )
    ]),

  lockByGatewayRefundId: async (tenantId, provider, gatewayRefundId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          eq(paymentRefunds.gatewayProvider, provider),
          eq(paymentRefunds.gatewayRefundId, gatewayRefundId)
        )
      )
      .for("update");
    return row ?? null;
  },

  /* A refund, locked (after its payment: the payment lock comes first everywhere) */
  lockById: async (tenantId, refundId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(paymentRefunds)
      .where(scoped(paymentRefunds, tenantId, eq(paymentRefunds.id, refundId)))
      .for("update");
    return row ?? null;
  },

  /* Serialises refunds of one student's credit (there is no payment row to lock) */
  lockStudentCredit: (tenantId, studentId, { dbc }) =>
    dbc.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`credit-refund:${tenantId}:${studentId}`}))`),

  /* Refunds of a student's credit (no payment) waiting for approval, in paise */
  awaitingCreditApproval: async (tenantId, studentId, { dbc }) => {
    const [row] = await dbc
      .select({ amount: sql`coalesce(sum(${paymentRefunds.amount}), 0)`.mapWith(Number) })
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          isNull(paymentRefunds.paymentId),
          eq(paymentRefunds.studentId, studentId),
          eq(paymentRefunds.status, "REQUESTED")
        )
      );
    return Math.round(row.amount * 100);
  },

  /* What the approval limit has already let through without a second person, in paise:
     on one payment, or (paymentId null) on one student's credit. So a large refund cannot
     be split into small ones to avoid approval. */
  autoApprovedSoFar: async (tenantId, { paymentId, studentId }, { dbc }) => {
    const [row] = await dbc
      .select({ amount: sql`coalesce(sum(${paymentRefunds.amount}), 0)`.mapWith(Number) })
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          eq(paymentRefunds.autoApproved, true),
          inArray(paymentRefunds.status, APPROVED_REFUND_STATUSES),
          paymentId
            ? eq(paymentRefunds.paymentId, paymentId)
            : and(isNull(paymentRefunds.paymentId), eq(paymentRefunds.studentId, studentId))
        )
      );
    return Math.round(row.amount * 100);
  },

  /* Refunds of a payment set aside but not booked yet, in paise: requests waiting for
     approval, and (statuses) approved ones waiting for the gateway's answer */
  awaitingApproval: async (tenantId, paymentId, { dbc, statuses = ["REQUESTED", "SUBMITTING"] }) => {
    const [row] = await dbc
      .select({ amount: sql`coalesce(sum(${paymentRefunds.amount}), 0)`.mapWith(Number) })
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          eq(paymentRefunds.paymentId, paymentId),
          inArray(paymentRefunds.status, statuses)
        )
      );
    return Math.round(row.amount * 100);
  },

  /* A payment's refund waiting for the gateway's answer, locked (after the payment) */
  lockSubmitting: async (tenantId, paymentId, refundId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          eq(paymentRefunds.id, refundId),
          eq(paymentRefunds.paymentId, paymentId),
          eq(paymentRefunds.status, "SUBMITTING")
        )
      )
      .for("update");
    return row ?? null;
  },

  /* Refunds still waiting for the gateway's answer since before `before`, oldest first */
  submittingSince: (tenantId, before) =>
    base.findMany(tenantId, {
      conditions: [eq(paymentRefunds.status, "SUBMITTING"), lt(paymentRefunds.updatedAt, before)],
      orderBy: asc(paymentRefunds.updatedAt)
    }),

  /* What a payment's executed refunds (processed or pending) took from its invoice and its credit, in paise */
  takenSoFar: async (tenantId, paymentId, { dbc }) => {
    const [row] = await dbc
      .select({
        fromInvoice: sql`coalesce(sum(${paymentRefunds.fromInvoice}), 0)`.mapWith(Number),
        fromCredit: sql`coalesce(sum(${paymentRefunds.fromCredit}), 0)`.mapWith(Number)
      })
      .from(paymentRefunds)
      .where(
        scoped(
          paymentRefunds,
          tenantId,
          eq(paymentRefunds.paymentId, paymentId),
          inArray(paymentRefunds.status, EXECUTED_REFUND_STATUSES)
        )
      );
    return { fromInvoice: Math.round(row.fromInvoice * 100), fromCredit: Math.round(row.fromCredit * 100) };
  },

  /* Keep payments.refunded_amount in step (never below 0 or above the payment) */
  addToPayment: (tenantId, paymentId, amount, { dbc }) =>
    dbc
      .update(payments)
      .set({
        refundedAmount: sql`least(${payments.amount}, greatest(0, ${payments.refundedAmount} + ${amount}))`,
        updatedAt: new Date()
      })
      .where(scoped(payments, tenantId, eq(payments.id, paymentId)))
};
