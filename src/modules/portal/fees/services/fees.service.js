import { notFound } from "../../../../common/http/errors.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { invoiceFamilyView, invoiceService } from "../../../finance/invoices/index.js";
import {
  paymentFamilyView,
  paymentService,
  receiptService,
  refundReceiptService,
  refundService
} from "../../../finance/payments/index.js";
import { paymentSettingsService } from "../../../finance/payment-settings/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

/* Refund requests and rejections are the school's own deliberation; families see refunds once approved */
const FAMILY_REFUND_STATUSES = ["PENDING", "PROCESSED", "FAILED"];

/* The invoice, if it belongs to a student the caller may see */
const ownInvoice = async (ctx, studentId, invoiceId) => {
  await studentAccess.assert(ctx, studentId);
  const invoice = await invoiceService.findById(ctx, invoiceId);
  if (!invoice || invoice.studentId !== studentId) throw notFound("Invoice");
  return invoice;
};

/* Every answer is the family view of the finance records (AR-CQF-1): no staff identities,
   notes, reasons or gateway ids */
export const feesService = {
  /* onlinePayments: the school takes payments online (else the family pays at the fee counter) */
  statement: async (ctx, studentId, query) => {
    await studentAccess.assert(ctx, studentId);
    const [statement, onlinePayments] = await Promise.all([
      invoiceService.statement(ctx, studentId, query),
      paymentSettingsService.onlinePaymentsAvailable(ctx)
    ]);
    return {
      ...invoiceFamilyView.statement({
        ...statement,
        refunds: statement.refunds.filter(r => FAMILY_REFUND_STATUSES.includes(r.status))
      }),
      onlinePayments
    };
  },

  /* With the school's currency, as on the statement (the family view: AR-CQF-1) */
  invoice: async (ctx, studentId, invoiceId) => {
    await ownInvoice(ctx, studentId, invoiceId);
    const [invoice, school, onlinePayments] = await Promise.all([
      invoiceService.getById(ctx, invoiceId),
      getTenant(ctx.tenantId),
      paymentSettingsService.onlinePaymentsAvailable(ctx)
    ]);
    return { ...invoiceFamilyView.detail(invoice), currency: school?.currency ?? "INR", onlinePayments };
  },

  startPayment: async (ctx, studentId, invoiceId, { amount } = {}, options = {}) => {
    await ownInvoice(ctx, studentId, invoiceId);
    return paymentService.createOnlineOrder(ctx, invoiceId, { amount }, options);
  },

  /* Whose order it is is checked first: another family's order is "not found" and nothing is
     settled (the gateway's webhook or the reconciliation job records a payment really made) */
  confirmPayment: async (ctx, body) => {
    const order = await paymentService.findOnlineOrder(ctx, body.orderId);
    if (!order) throw notFound("Payment order");
    await studentAccess.assert(ctx, order.studentId);
    return paymentFamilyView.paymentWithInvoice(await paymentService.confirmOnline(ctx, body));
  },

  receipt: async (ctx, paymentId) => {
    const payment = await paymentService.getById(ctx, paymentId);
    await studentAccess.assert(ctx, payment.studentId);
    return receiptService.pdf(ctx, paymentId);
  },

  /* A refund receipt of one's own child (404 for other families' refunds and for requests) */
  refundReceipt: async (ctx, refundId) => {
    const refund = await refundService.findById(ctx, refundId);
    if (!refund || !FAMILY_REFUND_STATUSES.includes(refund.status)) throw notFound("Refund");
    await studentAccess.assert(ctx, refund.studentId);
    return refundReceiptService.pdf(ctx, refundId);
  }
};
