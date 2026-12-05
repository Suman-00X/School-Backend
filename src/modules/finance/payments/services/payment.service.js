import { and, asc, between, desc, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { AppError, ERROR_CODES, conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { claimIdempotencyKey, completeIdempotencyKey } from "../../../../common/http/idempotency.js";
import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { paymentGateway } from "../../../../common/payments/gateway.js";
import { logger } from "../../../../common/logging/logger.js";
import { ROLES } from "../../../../common/auth/roles.js";
import env from "../../../../common/config/env.config.js";
import { getTenant, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { creditService } from "../../credits/index.js";
import { invoiceService } from "../../invoices/index.js";
import { financePostings } from "../../ledger/index.js";
import { paymentSettingsService } from "../../payment-settings/index.js";
import { financeSettingsService } from "../../settings/index.js";
import { MIN_ONLINE_PAYMENT, OPEN_INVOICE_STATUSES } from "../../shared/constants/finance.constants.js";
import { nextReceiptNumber } from "../../shared/utils/codes.util.js";
import { noonIn } from "../../shared/utils/date.util.js";
import { withUserName, withUserNames } from "../../shared/utils/userNames.util.js";
import { payments } from "../models/payment.schema.js";
import { paymentRepository } from "../repositories/payment.repository.js";
import { paymentRefundRepository } from "../repositories/paymentRefund.repository.js";
import { refundService } from "./refund.service.js";
import { lowerOf, sortOrder } from "../../../../common/database/sorting.js";
import { studentNameSort } from "../../../users/shared/utils/sort.util.js";

/* ?sort= fields of the payments list (the validator lists the same) */
const PAYMENT_SORTS = {
  paidAt: payments.paidAt,
  receiptNumber: lowerOf(payments.receiptNumber),
  student: studentNameSort(payments.studentId),
  amount: payments.amount,
  method: payments.method,
  status: payments.status,
  createdAt: payments.createdAt
};

export const PAYMENT_RECEIVED = "finance.payment.received";
/* The gateway reported an online payment that does not match its order: finance staff check it */
export const PAYMENT_NEEDS_REVIEW = "finance.payment.needsReview";

const withDetails = {
  invoice: {
    columns: {
      id: true,
      invoiceNumber: true,
      subtotal: true,
      discount: true,
      lateFee: true,
      total: true,
      amountPaid: true,
      balance: true,
      status: true
    }
  },
  student: {
    columns: { id: true, studentCode: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  }
};

const money = amount => Number(amount).toFixed(2);

const assertPayable = invoice => {
  if (!invoice) throw notFound("Invoice");
  if (invoice.status === "CANCELLED") throw unprocessable("This invoice is cancelled");
  if (invoice.status === "CARRIED_FORWARD")
    throw unprocessable("This invoice's balance was carried forward to a later year's invoice: pay that one instead");
  if (toMinor(invoice.balance) <= 0) throw unprocessable("This invoice is already fully paid");
};

const receiptNumberFor = async (tenantId, invoice, dbc) => {
  const year = await academicYearService.findById({ tenantId }, invoice.academicYearId, { dbc });
  return nextReceiptNumber(tenantId, year.startDate, { dbc });
};

/* The date of a counter payment, at the school: today by default; never in the future, never
   before its invoice was issued, and at most the finance settings' paymentBackdateDays back,
   unless an administrator gives a reason (kept on the payment and in the activity log).
   -> { paidAt (now for today, noon of the day for an earlier date), backdateReason } */
const counterPaymentDate = async (ctx, tx, invoice, { paidAt, backdateReason }) => {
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
        `A payment can be dated at most ${days} day(s) back (${earliest} or later); an administrator can record an older date with a reason`
      );
    }
    if (!backdateReason) throw unprocessable(`${day} is more than ${days} day(s) back: give a backdateReason`);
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

const refuseLikelyDuplicate = async (ctx, tx, invoice, { amount, method, reference }) => {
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
  const minutes = Math.max(0, Math.round((Date.now() - new Date(earlier.createdAt).getTime()) / 60_000));
  const what =
    method !== "CASH" && reference
      ? `${method} ${reference} is already recorded on ${invoice.invoiceNumber}`
      : `A ${method} payment of ${money(amount)} was recorded on ${invoice.invoiceNumber} ${minutes ? `${minutes} minute(s) ago` : "just now"}`;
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
const assertVoidable = async (ctx, tx, payment) => {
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

/* What a payer's app needs to open the gateway's checkout for a payment order */
const orderView = (payment, invoice, { keyId, currency }) => ({
  paymentId: payment.id,
  provider: payment.gatewayProvider,
  orderId: payment.gatewayOrderId,
  keyId,
  amount: payment.amount,
  amountMinor: toMinor(payment.amount),
  currency,
  invoiceNumber: invoice.invoiceNumber,
  invoiceBalance: invoice.balance
});

const announce = payment =>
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
const settleGatewayPayment = async ({ tenantId, provider, orderId, gatewayPaymentId, expectedMinor, currency }) => {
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
      const reported = `${money(amountDiffers ? fromMinor(expectedMinor) : payment.amount)} ${currency ?? school?.currency ?? ""}`;
      const reason =
        `The gateway reported payment ${gatewayPaymentId} of ${reported.trim()} ` +
        `for this order of ${money(payment.amount)} ${school?.currency ?? ""}`.trim();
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
            ? `${money(excess)} more than the balance of ${invoice.invoiceNumber}`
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

const NOT_CONFIRMED_YET = "If money was deducted, it will be confirmed automatically.";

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
        throw unprocessable(`The amount exceeds the invoice balance of ${invoice.balance}`);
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
    if (payMinor > toMinor(invoice.balance)) {
      throw unprocessable(`The amount exceeds the invoice balance of ${invoice.balance}`);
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
      currency: event.currency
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
          currency: captured.currency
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
