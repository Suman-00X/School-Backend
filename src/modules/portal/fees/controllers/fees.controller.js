import { sendFile } from "../../../../common/export/exporters.js";
import { created, ok } from "../../../../common/http/responses.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { feesService } from "../services/fees.service.js";

export const feesController = {
  statement: async (req, res) =>
    ok(
      res,
      await feesService.statement(req.context, req.params.studentId, req.query),
      "Fee statement retrieved successfully"
    ),

  invoice: async (req, res) =>
    ok(
      res,
      await feesService.invoice(req.context, req.params.studentId, req.params.invoiceId),
      "Invoice retrieved successfully"
    ),

  startPayment: async (req, res) => {
    const order = await feesService.startPayment(req.context, req.params.studentId, req.params.invoiceId, req.body, {
      idempotency: req.idempotency
    });
    /* Amounts as the school writes them (D-90) */
    const { money } = await schoolFormat(req.context.tenantId);
    return created(res, order, `Payment order created for ${money(order.amount)} of ${order.invoiceNumber}`);
  },

  confirmPayment: async (req, res) => {
    const payment = await feesService.confirmPayment(req.context, req.body);
    const credit = Number(payment.excessAmount);
    const { money } = await schoolFormat(req.context.tenantId);
    return ok(
      res,
      payment,
      `Payment confirmed. Receipt ${payment.receiptNumber}` +
        (credit > 0 ? `. ${money(credit)} more than the balance is kept as credit` : "")
    );
  },

  receipt: async (req, res) => {
    const { buffer, fileName } = await feesService.receipt(req.context, req.params.paymentId);
    return sendFile(res, { buffer, fileName, format: "pdf" });
  },

  refundReceipt: async (req, res) => {
    const { buffer, fileName } = await feesService.refundReceipt(req.context, req.params.refundId);
    return sendFile(res, { buffer, fileName, format: "pdf" });
  }
};
