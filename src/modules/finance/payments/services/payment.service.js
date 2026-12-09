import { asc, between, desc, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { claimIdempotencyKey, completeIdempotencyKey } from "../../../../common/http/idempotency.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { paymentGateway } from "../../../../common/payments/gateway.js";
import { logger } from "../../../../common/logging/logger.js";
import env from "../../../../common/config/env.config.js";
import { getTenant, schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { financePostings } from "../../ledger/index.js";
import { paymentSettingsService } from "../../payment-settings/index.js";
import { MIN_ONLINE_PAYMENT } from "../../shared/constants/finance.constants.js";
import { withUserName, withUserNames } from "../../shared/utils/userNames.util.js";
import { payments } from "../models/payment.schema.js";
import { paymentRepository } from "../repositories/payment.repository.js";
import { refundService } from "./refund.service.js";
import { sortOrder } from "../../../../common/database/sorting.js";
import { announce, invoiceService, settleGatewayPayment } from "./gatewaySettlement.service.js";
import {
  assertVoidable,
  counterPaymentDate,
  receiptNumberFor,
  refuseLikelyDuplicate
} from "./paymentChecks.service.js";
import { assertPayable, NOT_CONFIRMED_YET, orderView, PAYMENT_SORTS, withDetails } from "../utils/payment.util.js";

export { PAYMENT_NEEDS_REVIEW, PAYMENT_RECEIVED } from "./gatewaySettlement.service.js";
export { DUPLICATE_WINDOW_MINUTES } from "./paymentChecks.service.js";

export const paymentService = {
  /* Fees collected at the counter (cash, cheque, UPI, card, bank transfer). With an
     Idempotency-Key, a repeat of the request returns the first payment instead of a second. */
  recordOffline: async (
    ctx,
    invoiceId,
    { amount, method, reference, paidAt, backdateReason, notes, confirmDuplicate },
    { idempotency } = {}
  ) => {
    const outcome = await transaction(async tx => {
      const claimed = await claimIdempotencyKey(ctx.tenantId, idempotency, tx);
      if (claimed && !claimed.fresh) return { replayOf: claimed.resourceId };
      const invoice = await invoiceService.lockForUpdate(ctx.tenantId, invoiceId, { dbc: tx });
      assertPayable(invoice);
      if (toMinor(amount) > toMinor(invoice.balance)) {
        const { money } = await schoolFormat(ctx.tenantId);
        throw unprocessable(`The amount exceeds the invoice balance of ${money(invoice.balance)}`);
      }
      const dated = await counterPaymentDate(ctx, tx, invoice, { paidAt, backdateReason });
      if (!confirmDuplicate) await refuseLikelyDuplicate(ctx, tx, invoice, { amount, method, reference });
      const created = await paymentRepository.create(
        ctx.tenantId,
        {
          invoiceId,
          studentId: invoice.studentId,
          amount,
          balanceAfter: fromMinor(toMinor(invoice.balance) - toMinor(amount)),
          method,
          status: "SUCCEEDED",
          receiptNumber: await receiptNumberFor(ctx.tenantId, invoice, tx),
          ...dated,
          reference,
          receivedBy: ctx.userId,
          notes
        },
        { dbc: tx }
      );
      await invoiceService.applyPayment(ctx.tenantId, invoice, amount, { dbc: tx });
      await financePostings.paymentReceived(
        ctx,
        { payment: created, invoice, appliedMinor: toMinor(amount) },
        { dbc: tx }
      );
      await completeIdempotencyKey(claimed, created.id, tx);
      return { payment: created };
    });

    if (outcome.replayOf) return paymentService.getById(ctx, outcome.replayOf);
    await announce(outcome.payment);
    return paymentService.getById(ctx, outcome.payment.id);
  },

  /* Administrator: void a counter payment recorded by mistake (keyed twice, wrong invoice,
     a cheque that bounced). The invoice owes the amount again, the receipt is kept and
     marked VOID, and a reversing journal entry is posted today. */
  voidPayment: async (ctx, paymentId, { reason }) => {
    await transaction(async tx => {
      const payment = await paymentRepository.lockById(ctx.tenantId, paymentId, { dbc: tx });
      await assertVoidable(ctx, tx, payment);
      const invoice = await invoiceService.lockForUpdate(ctx.tenantId, payment.invoiceId, { dbc: tx });
      await invoiceService.removePayment(ctx.tenantId, invoice, payment.amount, { dbc: tx });
      const voided = await paymentRepository.update(
        ctx.tenantId,
        payment.id,
        { status: "VOIDED", voidedBy: ctx.userId, voidedAt: new Date(), voidReason: reason },
        { dbc: tx }
      );
      await financePostings.paymentVoided(ctx, { payment: voided, invoice }, { dbc: tx });
    });
    return paymentService.getById(ctx, paymentId);
  },

  /* Start an online payment with the school's own gateway keys -> checkout details.
     The payer chooses the amount, up to the balance (default: all of it), and at least
     MIN_ONLINE_PAYMENT unless that would be more than the balance (D-21). */
  createOnlineOrder: async (ctx, invoiceId, { amount } = {}, { idempotency } = {}) => {
    const invoice = await invoiceService.findById(ctx, invoiceId);
    if (!invoice) throw notFound("Invoice");
    const credentials = await paymentSettingsService.credentialsFor(ctx);
    assertPayable(invoice);

    const payMinor = amount === undefined ? toMinor(invoice.balance) : toMinor(amount);
    const { money } = await schoolFormat(ctx.tenantId);
    if (payMinor > toMinor(invoice.balance)) {
      throw unprocessable(`The amount exceeds the invoice balance of ${money(invoice.balance)}`);
    }
    const minimumMinor = Math.min(toMinor(MIN_ONLINE_PAYMENT), toMinor(invoice.balance));
    if (payMinor < minimumMinor) {
      throw unprocessable(
        `The minimum online payment is ${money(MIN_ONLINE_PAYMENT)}, or the full balance of ${money(invoice.balance)}`
      );
    }

    const gateway = paymentGateway();
    const tenant = await getTenant(ctx.tenantId);
    const order = await gateway.createOrder(credentials, {
      amountMinor: payMinor,
      currency: tenant?.currency ?? "INR",
      receipt: invoice.invoiceNumber,
      notes: { tenantId: ctx.tenantId, invoiceId }
    });
    /* A concurrent repeat with the same Idempotency-Key leaves its gateway order unused
       (nothing is charged on an order nobody pays) and answers with the first one */
    const outcome = await transaction(async tx => {
      const claimed = await claimIdempotencyKey(ctx.tenantId, idempotency, tx);
      if (claimed && !claimed.fresh) return { replayOf: claimed.resourceId };
      const payment = await paymentRepository.create(
        ctx.tenantId,
        {
          invoiceId,
          studentId: invoice.studentId,
          amount: fromMinor(order.amountMinor),
          method: "ONLINE",
          status: "PENDING",
          gatewayProvider: gateway.name,
          gatewayOrderId: order.orderId,
          receivedBy: ctx.userId
        },
        { dbc: tx }
      );
      await completeIdempotencyKey(claimed, payment.id, tx);
      return { payment };
    });
    const payment = outcome.payment ?? (await paymentRepository.findById(ctx.tenantId, outcome.replayOf));
    return orderView(payment, invoice, { keyId: order.keyId, currency: order.currency });
  },

  /* Checkout callback: the browser/app sends what the gateway returned, verified with the
     school's key secret; then the gateway is asked whether the payment was captured, and for
     how much, before it is settled */
  confirmOnline: async (ctx, { orderId, paymentId, signature }) => {
    const credentials = await paymentSettingsService.credentialsFor(ctx);
    const gateway = paymentGateway();
    if (!gateway.verifyPayment(credentials, { orderId, paymentId, signature })) {
      throw unprocessable(`The payment could not be verified. ${NOT_CONFIRMED_YET}`);
    }
    let captured;
    try {
      captured = await gateway.fetchPayment(credentials, { paymentId, orderId });
    } catch (error) {
      logger.warn({ err: error, orderId, paymentId }, "Could not read a payment from the gateway");
      throw unprocessable(`The payment gateway could not be reached to confirm the payment. ${NOT_CONFIRMED_YET}`);
    }
    if (captured.orderId && captured.orderId !== orderId) {
      throw unprocessable(`The payment could not be verified. ${NOT_CONFIRMED_YET}`);
    }
    if (!captured.captured) {
      throw unprocessable(`The payment gateway has not captured this payment yet. ${NOT_CONFIRMED_YET}`);
    }
    const settled = await settleGatewayPayment({
      tenantId: ctx.tenantId,
      provider: gateway.name,
      orderId,
      gatewayPaymentId: paymentId,
      expectedMinor: captured.amountMinor,
      currency: captured.currency
    });
    if (!settled) throw notFound("Payment order");
    if (settled.needsReview) {
      throw unprocessable(
        "The amount the payment gateway reports differs from this payment order, so it was not recorded as paid. The school's accounts team has been told and will check it."
      );
    }
    return paymentService.getById(ctx, settled.payment.id);
  },

  /* Gateway webhook for one school (no user): verified with that school's webhook secret */
  handleWebhook: async (tenantId, rawBody, signature) => {
    const credentials = await paymentSettingsService.credentialsFor({ tenantId });
    const gateway = paymentGateway();
    if (!gateway.verifyWebhook(credentials, rawBody, signature)) throw unprocessable("Invalid webhook signature");
    const event = gateway.parseWebhook(JSON.parse(rawBody.toString()));
    if (event?.refund) return refundService.fromGateway(tenantId, gateway.name, event.refund);
    if (!event?.captured) return { handled: false };
    /* Defence in depth: the captured amount and currency must be the order's (else flagged) */
    const settled = await settleGatewayPayment({
      tenantId,
      provider: gateway.name,
      orderId: event.orderId,
      gatewayPaymentId: event.paymentId,
      expectedMinor: event.amountMinor,
      currency: event.currency,
      via: "WEBHOOK"
    });
    return settled?.needsReview ? { handled: false, needsReview: true } : { handled: Boolean(settled) };
  },

  /* Reconciliation (job): online orders still PENDING after PAYMENT_ORDER_RECONCILE_MINUTES
     are looked up at the gateway. A captured payment is settled (as its webhook would have);
     an order nobody paid becomes EXPIRED after PAYMENT_ORDER_EXPIRY_MINUTES. Flagged ones
     wait for a person. -> { settled, review, expired, waiting, unknown } */
  reconcilePendingOrders: async (
    ctx,
    {
      reconcileAfterMinutes = env.paymentOrders.reconcileAfterMinutes,
      expireAfterMinutes = env.paymentOrders.expiryMinutes
    } = {}
  ) => {
    const counts = { settled: 0, review: 0, expired: 0, waiting: 0, unknown: 0 };
    const gateway = paymentGateway();
    const now = Date.now();
    const pending = await paymentRepository.findMany(ctx.tenantId, {
      conditions: [
        eq(payments.status, "PENDING"),
        eq(payments.method, "ONLINE"),
        eq(payments.gatewayProvider, gateway.name),
        isNull(payments.reviewReason),
        lt(payments.createdAt, new Date(now - reconcileAfterMinutes * 60_000))
      ],
      orderBy: asc(payments.createdAt)
    });
    if (!pending.length) return counts;
    const credentials = await paymentSettingsService.credentialsFor(ctx).catch(() => null);
    if (!credentials) return { ...counts, unknown: pending.length };

    for (const order of pending) {
      let attempts;
      try {
        attempts = await gateway.orderPayments(credentials, order.gatewayOrderId);
      } catch (error) {
        logger.warn({ err: error, orderId: order.gatewayOrderId }, "Could not read an order's payments");
        counts.unknown++;
        continue;
      }
      const captured = attempts.find(attempt => attempt.captured);
      if (captured) {
        const settled = await settleGatewayPayment({
          tenantId: ctx.tenantId,
          provider: gateway.name,
          orderId: order.gatewayOrderId,
          gatewayPaymentId: captured.paymentId,
          expectedMinor: captured.amountMinor,
          currency: captured.currency,
          via: "RECONCILIATION"
        });
        counts[settled?.needsReview ? "review" : "settled"]++;
      } else if (
        new Date(order.createdAt).getTime() < now - expireAfterMinutes * 60_000 &&
        !attempts.some(attempt => attempt.status === "authorized")
      ) {
        await paymentRepository.update(
          ctx.tenantId,
          order.id,
          { status: "EXPIRED" },
          {
            conditions: [eq(payments.status, "PENDING")]
          }
        );
        counts.expired++;
      } else counts.waiting++;
    }
    return counts;
  },

  /* receivedBy: who recorded it at the counter (or started the online payment) */
  list: async (ctx, { page, limit, sort, studentId, invoiceId, receivedBy, method, status, needsReview, from, to }) => {
    const result = await paymentRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      orderBy: sortOrder(sort, PAYMENT_SORTS) ?? desc(payments.paidAt),
      conditions: [
        studentId && eq(payments.studentId, studentId),
        invoiceId && eq(payments.invoiceId, invoiceId),
        receivedBy && eq(payments.receivedBy, receivedBy),
        method && eq(payments.method, method),
        status && eq(payments.status, status),
        needsReview && isNotNull(payments.reviewReason),
        from && to && between(payments.paidAt, new Date(`${from}T00:00:00Z`), new Date(`${to}T23:59:59Z`))
      ].filter(Boolean)
    });
    return { ...result, rows: await withUserNames(ctx, result.rows, ["receivedBy", "voidedBy"]) };
  },

  getById: async (ctx, paymentId) => {
    const payment = await paymentRepository.findById(ctx.tenantId, paymentId, { with: withDetails });
    if (!payment) throw notFound("Payment");
    return withUserName(ctx, payment, ["receivedBy", "voidedBy"]);
  },

  /* The online order a gateway order id belongs to (null: none), so the portal can check whose
     child it is before anything is settled */
  findOnlineOrder: async (ctx, orderId) => {
    const [order] = await paymentRepository.findMany(ctx.tenantId, {
      conditions: [eq(payments.gatewayProvider, paymentGateway().name), eq(payments.gatewayOrderId, orderId)]
    });
    return order ?? null;
  },

  /* For other submodules */
  forInvoice: async (ctx, invoiceId) =>
    withUserNames(
      ctx,
      await paymentRepository.findMany(ctx.tenantId, {
        conditions: [eq(payments.invoiceId, invoiceId)],
        orderBy: desc(payments.createdAt)
      }),
      ["receivedBy", "voidedBy"]
    ),

  forStudent: (ctx, studentId, invoiceIds) =>
    invoiceIds.length
      ? paymentRepository.findMany(ctx.tenantId, {
          conditions: [
            eq(payments.studentId, studentId),
            eq(payments.status, "SUCCEEDED"),
            inArray(payments.invoiceId, invoiceIds)
          ],
          orderBy: desc(payments.paidAt)
        })
      : []
};
