/* Payment rules and shapes without side effects: list sorts and details, whether an invoice is payable, the checkout view */
import { lowerOf } from "../../../../common/database/sorting.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { toMinor } from "../../../../common/money/money.js";
import { studentNameSort } from "../../../users/shared/index.js";
import { payments } from "../models/payment.schema.js";

/* ?sort= fields of the payments list (the validator lists the same) */
export const PAYMENT_SORTS = {
  paidAt: payments.paidAt,
  receiptNumber: lowerOf(payments.receiptNumber),
  student: studentNameSort(payments.studentId),
  amount: payments.amount,
  method: payments.method,
  status: payments.status,
  createdAt: payments.createdAt
};

export const withDetails = {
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

export const money = amount => Number(amount).toFixed(2);

export const assertPayable = invoice => {
  if (!invoice) throw notFound("Invoice");
  if (invoice.status === "CANCELLED") throw unprocessable("This invoice is cancelled");
  if (invoice.status === "CARRIED_FORWARD")
    throw unprocessable("This invoice's balance was carried forward to a later year's invoice: pay that one instead");
  if (toMinor(invoice.balance) <= 0) throw unprocessable("This invoice is already fully paid");
};

/* What a payer's app needs to open the gateway's checkout for a payment order */
export const orderView = (payment, invoice, { keyId, currency }) => ({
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

export const NOT_CONFIRMED_YET = "If money was deducted, it will be confirmed automatically.";
