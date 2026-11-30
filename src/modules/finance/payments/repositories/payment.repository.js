import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { payments } from "../models/payment.schema.js";

const base = createRepository({
  table: payments,
  queryKey: "payments",
  orderBy: desc(payments.createdAt)
});

export const paymentRepository = {
  ...base,

  /* A payment, locked (payment before its invoice, as refunds and settlement do) */
  lockById: async (tenantId, paymentId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(payments)
      .where(scoped(payments, tenantId, eq(payments.id, paymentId)))
      .for("update");
    return row ?? null;
  },

  /* The latest successful payment on an invoice that looks like the same one again: the
     same non-cash instrument (method + reference) at any time, or the same method, amount
     and reference (none for cash) since `since` */
  findLikelyDuplicate: async (tenantId, { invoiceId, method, reference, amount, since }, { dbc }) => {
    const sameReference = reference ? eq(payments.reference, reference) : isNull(payments.reference);
    const [row] = await dbc
      .select()
      .from(payments)
      .where(
        scoped(
          payments,
          tenantId,
          eq(payments.invoiceId, invoiceId),
          eq(payments.method, method),
          eq(payments.status, "SUCCEEDED"),
          method !== "CASH" && reference
            ? sameReference
            : and(sameReference, eq(payments.amount, amount), gte(payments.createdAt, since))
        )
      )
      .orderBy(desc(payments.createdAt))
      .limit(1);
    return row ?? null;
  }
};
