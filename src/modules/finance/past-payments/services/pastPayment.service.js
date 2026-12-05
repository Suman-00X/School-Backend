import { asc, desc, eq, inArray } from "drizzle-orm";
import { pastPayments } from "../models/pastPayment.schema.js";
import { pastPaymentRepository } from "../repositories/pastPayment.repository.js";

/* A row's identity: the same student, date, amount and old receipt number is the same payment */
export const pastPaymentKey = ({ studentId, paidOn, amount, receiptNumber }) =>
  `${studentId}|${paidOn}|${Number(amount).toFixed(2)}|${(receiptNumber ?? "").toUpperCase()}`;

export const pastPaymentService = {
  /* A student's payments from before the school moved in, latest first */
  forStudent: (ctx, studentId) =>
    pastPaymentRepository.findMany(ctx.tenantId, {
      conditions: [eq(pastPayments.studentId, studentId)],
      orderBy: [desc(pastPayments.paidOn), asc(pastPayments.receiptNumber)]
    }),

  /* For imports: which of these keys are already recorded -> Set */
  existingKeys: async (ctx, keys) =>
    keys.length
      ? new Set(
          (
            await pastPaymentRepository.findMany(ctx.tenantId, { conditions: [inArray(pastPayments.entryKey, keys)] })
          ).map(row => row.entryKey)
        )
      : new Set(),

  /* For imports: record one (read-only from then on) */
  record: (ctx, { studentId, paidOn, amount, receiptNumber, method, description }) =>
    pastPaymentRepository.create(ctx.tenantId, {
      studentId,
      paidOn,
      amount,
      receiptNumber,
      method,
      description,
      entryKey: pastPaymentKey({ studentId, paidOn, amount, receiptNumber })
    })
};
