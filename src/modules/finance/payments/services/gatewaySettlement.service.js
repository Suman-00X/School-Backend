/* Settling online payments the gateway reports captured, and the payment events */
import { and, eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { logger } from "../../../../common/logging/logger.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { creditService } from "../../credits/index.js";
import { invoiceService } from "../../invoices/index.js";
import { financePostings } from "../../ledger/index.js";
import { OPEN_INVOICE_STATUSES } from "../../shared/constants/finance.constants.js";
import { payments } from "../models/payment.schema.js";
import { receiptNumberFor } from "./paymentChecks.service.js";
import { amountText } from "../../../../common/utils/format.util.js";

/* The payment service reaches the invoices entry through here: a second import of it from this
   submodule would add an import cycle inside finance (npm run check:cycles counts them) */
export { invoiceService };

export const PAYMENT_RECEIVED = "finance.payment.received";
/* The gateway reported an online payment that does not match its order: finance staff check it */
export const PAYMENT_NEEDS_REVIEW = "finance.payment.needsReview";

export const announce = payment =>
  publish(PAYMENT_RECEIVED, {
    tenantId: payment.tenantId,
    paymentId: payment.id,
    invoiceId: payment.invoiceId,
    studentId: payment.studentId
  });

/* Mark a gateway payment as succeeded and apply it to the invoice, under the invoice's
   row lock. Two payments in flight can together exceed the balance: whatever is more
   than the balance at that moment (all of it, if the invoice was cancelled meanwhile)
   is kept as the student's credit, never added to the invoice. Safe to call twice
   (checkout callback and webhook both arrive): the second call is a no-op. An expired order
   that is paid after all is settled too.
   expectedMinor / currency: what the gateway reports it captured. A difference from the
   order is never settled: the payment is flagged (reviewReason) for finance staff, who are
   told. -> { payment, needsReview } or null for an unknown order */
export const settleGatewayPayment = async ({
  tenantId,
  provider,
  orderId,
  gatewayPaymentId,
  expectedMinor,
  currency
}) => {
  const school = await getTenant(tenantId);
  const settled = await transaction(async tx => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.isActive, true),
          eq(payments.gatewayProvider, provider),
          eq(payments.gatewayOrderId, orderId)
        )
      )
      .for("update");
    if (!payment) return null;
    if (payment.status === "SUCCEEDED") return { payment, fresh: false };
    const orderMinor = toMinor(payment.amount);
    const amountDiffers = Number.isInteger(expectedMinor) && expectedMinor !== orderMinor;
    const currencyDiffers = Boolean(currency && school && currency !== school.currency);
    if (amountDiffers || currencyDiffers) {
      const reported = `${amountText(amountDiffers ? fromMinor(expectedMinor) : payment.amount)} ${currency ?? school?.currency ?? ""}`;
      const reason =
        `The gateway reported payment ${gatewayPaymentId} of ${reported.trim()} ` +
        `for this order of ${amountText(payment.amount)} ${school?.currency ?? ""}`.trim();
      logger.warn({ tenantId, orderId, expectedMinor, orderMinor, currency }, "Gateway payment differs from its order");
      const [flagged] = await tx
        .update(payments)
        .set({ reviewReason: reason })
        .where(eq(payments.id, payment.id))
        .returning();
      return { payment: flagged, needsReview: true, freshFlag: !payment.reviewReason };
    }

    const invoice = await invoiceService.lockForUpdate(tenantId, payment.invoiceId, { dbc: tx });
    const open = OPEN_INVOICE_STATUSES.includes(invoice.status);
    const appliedMinor = open ? Math.min(toMinor(payment.amount), toMinor(invoice.balance)) : 0;
    const excess = fromMinor(toMinor(payment.amount) - appliedMinor);

    const [updated] = await tx
      .update(payments)
      .set({
        status: "SUCCEEDED",
        gatewayPaymentId,
        paidAt: new Date(),
        receiptNumber: await receiptNumberFor(tenantId, invoice, tx),
        excessAmount: excess,
        balanceAfter: open ? fromMinor(toMinor(invoice.balance) - appliedMinor) : 0,
        reviewReason: null
      })
      .where(eq(payments.id, payment.id))
      .returning();
    if (appliedMinor > 0) await invoiceService.applyPayment(tenantId, invoice, fromMinor(appliedMinor), { dbc: tx });
    if (toMinor(excess) > 0) {
      await creditService.addOverpayment(
        { tenantId },
        {
          studentId: payment.studentId,
          paymentId: payment.id,
          amount: excess,
          notes: open
            ? `${amountText(excess)} more than the balance of ${invoice.invoiceNumber}`
            : `${invoice.invoiceNumber} was ${invoice.status === "PAID" ? "already paid" : "cancelled"}`
        },
        { dbc: tx }
      );
    }
    await financePostings.paymentReceived({ tenantId }, { payment: updated, invoice, appliedMinor }, { dbc: tx });
    return { payment: updated, fresh: true };
  });

  if (settled?.fresh) await announce(settled.payment);
  if (settled?.freshFlag) {
    await publish(PAYMENT_NEEDS_REVIEW, {
      tenantId,
      paymentId: settled.payment.id,
      invoiceId: settled.payment.invoiceId,
      studentId: settled.payment.studentId
    });
  }
  return settled && { payment: settled.payment, needsReview: Boolean(settled.needsReview) };
};
