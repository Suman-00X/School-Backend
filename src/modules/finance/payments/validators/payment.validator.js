import { z } from "../../../../common/validation/zod.js";
import { date, id, idParams, listQuery, optionalText, text } from "../../../../common/validation/schemas.js";
import {
  OFFLINE_PAYMENT_METHODS,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  REFUND_METHODS,
  REFUND_STATUSES
} from "../../shared/constants/finance.constants.js";
import { amount } from "../../shared/validators/finance.validators.js";

export const paymentValidators = {
  recordOffline: {
    params: idParams("invoiceId"),
    body: z
      .object({
        amount: amount(),
        method: z.enum(OFFLINE_PAYMENT_METHODS),
        reference: optionalText(100),
        /* At the school: today (default) or up to the finance settings' back-dating window
           before it, never before the invoice was issued; older needs an administrator and
           backdateReason */
        paidAt: date().optional(),
        backdateReason: optionalText(500),
        notes: optionalText(500),
        /* Record it although it looks like a payment already recorded (see DUPLICATE_WINDOW_MINUTES) */
        confirmDuplicate: z.boolean().optional()
      })
      .refine(p => p.method === "CASH" || p.reference, {
        path: ["reference"],
        message: "is required for non-cash payments"
      })
  },
  /* Online: any amount up to the balance (default: the whole balance) */
  createOrder: { params: idParams("invoiceId"), body: z.object({ amount: amount().optional() }) },
  confirm: { body: z.object({ orderId: text(100), paymentId: text(100), signature: text(256) }) },
  list: {
    query: listQuery(
      {
        studentId: id().optional(),
        invoiceId: id().optional(),
        /* The user who received it */
        receivedBy: id().optional(),
        method: z.enum(PAYMENT_METHODS).optional(),
        status: z.enum(PAYMENT_STATUSES).optional(),
        /* Online payments the gateway reported differently from their order */
        needsReview: z
          .enum(["true", "false"])
          .transform(v => v === "true")
          .optional(),
        from: date().optional(),
        to: date().optional()
      },
      { sort: ["paidAt", "receiptNumber", "student", "amount", "method", "status", "createdAt"] }
    )
  },
  getById: { params: idParams("paymentId") },
  /* A counter payment recorded by mistake */
  voidPayment: { params: idParams("paymentId"), body: z.object({ reason: text(500) }) },
  webhook: { params: idParams("tenantId") },

  /* Default amount: everything still refundable */
  refund: {
    params: idParams("paymentId"),
    body: z
      .object({
        amount: amount().optional(),
        method: z.enum(REFUND_METHODS).optional(),
        reason: text(500),
        reference: optionalText(100)
      })
      .refine(r => !r.method || ["ORIGINAL", "CASH"].includes(r.method) || r.reference, {
        path: ["reference"],
        message: "is required when paying back by cheque, UPI or bank transfer"
      })
  },
  /* Default amount: all of the credit not already waiting for approval */
  creditRefund: {
    params: idParams("studentId"),
    body: z
      .object({
        amount: amount().optional(),
        method: z.enum(REFUND_METHODS.filter(m => m !== "ORIGINAL")),
        reason: text(500),
        reference: optionalText(100)
      })
      .refine(r => r.method === "CASH" || r.reference, {
        path: ["reference"],
        message: "is required when paying back by cheque, UPI or bank transfer"
      })
  },
  listRefunds: {
    query: listQuery({
      studentId: id().optional(),
      paymentId: id().optional(),
      /* Refunds of a student's credit (no payment) */
      creditOnly: z
        .enum(["true", "false"])
        .transform(v => v === "true")
        .optional(),
      status: z.enum(REFUND_STATUSES).optional(),
      /* Gateway refunds the books could not fully cover */
      needsReview: z
        .enum(["true", "false"])
        .transform(v => v === "true")
        .optional(),
      from: date().optional(),
      to: date().optional()
    })
  },
  getRefund: { params: idParams("refundId") },
  approveRefund: { params: idParams("refundId") },
  rejectRefund: { params: idParams("refundId"), body: z.object({ reason: text(500) }) }
};
