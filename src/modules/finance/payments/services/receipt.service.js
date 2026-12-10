import { drawLetterhead, logoBytes } from "../../../../common/export/branding.js";
import { renderPdf } from "../../../../common/export/exporters.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { toMinor } from "../../../../common/money/money.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { concessionSummary, invoiceService } from "../../invoices/index.js";
import { schoolFormatter } from "../../../../common/utils/format.util.js";
import { PAYMENT_METHOD_LABELS } from "../../shared/constants/finance.constants.js";
import { paymentService } from "./payment.service.js";

/* What an invoice bills, for its heading: the installment, or what kind of bill it is */
const KIND_LABELS = { AD_HOC: "Charges", OPENING_BALANCE: "Opening balance", ARREARS: "Previous dues" };
export const invoiceLabel = invoice => invoice.installment?.name ?? KIND_LABELS[invoice.kind] ?? "Fees";

/* Fee lines as a small table: head, gross, concession, net, each fee line followed by its
   concessions. Every row moves the cursor down by its own height (a fee name may wrap; a
   concession row has empty cells, which move nothing by themselves), and a row that does not
   fit starts a new page under the column headings again. */
export const drawReceiptLines = (doc, lines, format) => {
  const left = doc.page.margins.left;
  const columns = [
    { header: "Fee", x: left, width: 215, align: "left" },
    { header: "Gross", x: left + 215, width: 100, align: "right" },
    { header: "Concession", x: left + 315, width: 100, align: "right" },
    { header: "Net", x: left + 415, width: 100, align: "right" }
  ];
  const headings = { values: columns.map(c => c.header), bold: true, color: "#555" };
  const row = ({ values, bold = false, color = "#000" }) => {
    doc
      .font(bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(9)
      .fillColor(color);
    const height = Math.max(
      ...columns.map((column, index) => doc.heightOfString(values[index] || " ", { width: column.width }))
    );
    const gap = doc.currentLineHeight() * 0.6;
    if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      if (values !== headings.values) row(headings);
      doc
        .font(bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(9)
        .fillColor(color);
    }
    const y = doc.y;
    columns.forEach((column, index) => {
      if (values[index]) doc.text(values[index], column.x, y, { width: column.width, align: column.align });
    });
    doc.x = left;
    doc.y = y + height + gap;
  };
  row(headings);
  for (const line of lines) {
    row({
      values: [
        line.description,
        format(line.amount),
        toMinor(line.discount) ? `- ${format(line.discount)}` : "-",
        format(line.netAmount)
      ]
    });
    for (const concession of line.concessions ?? []) {
      row({ values: [`    ${concession.name}`, "", `- ${format(concession.amount)}`, ""], color: "#555" });
    }
  }
  doc.font("Helvetica").fillColor("#000");
};

/* "UPI (UPI-0001)": the method, with the payer's reference when there is one */
const methodText = payment =>
  (PAYMENT_METHOD_LABELS[payment.method] ?? payment.method) + (payment.reference ? ` (${payment.reference})` : "");

/* A printable receipt for a successful payment: what the invoice charged (with the
   concessions applied and any late fee or waiver), and what this payment paid. A voided
   payment's receipt is still printable, marked VOID with when and why. */
export const receiptService = {
  pdf: async (ctx, paymentId) => {
    const payment = await paymentService.getById(ctx, paymentId);
    if (!["SUCCEEDED", "VOIDED"].includes(payment.status))
      throw unprocessable("Receipts are available only for successful payments");
    const voided = payment.status === "VOIDED";
    const invoice = await invoiceService.findDetailed(ctx, payment.invoiceId);
    const tenant = await getTenant(ctx.tenantId);
    /* Amounts, dates and times as the school writes them (D-90) */
    const school = schoolFormatter(tenant);
    const format = school.money;
    const student = payment.student;
    const concessions = concessionSummary(invoice.lines);
    const applied = Number(payment.amount) - Number(payment.excessAmount);

    const logo = await logoBytes(tenant);

    const buffer = await renderPdf(doc => {
      drawLetterhead(doc, tenant, logo);
      doc.moveDown().fillColor("#000").fontSize(14).text("Fee Receipt", { align: "center" });
      if (voided) {
        doc
          .moveDown(0.3)
          .fillColor("#b00020")
          .fontSize(20)
          .text("VOID", { align: "center" })
          .fontSize(10)
          .text(
            `This payment was voided on ${school.date(payment.voidedAt)}: ${payment.voidReason}. ` +
              "It does not count as paid.",
            { align: "center" }
          )
          .fillColor("#000");
      }
      doc.moveDown();

      /* Label and value side by side across the page; a long value wraps in its own column
         (P2: a label and value run on in one 160 pt column split "UPI (UPI- / E2E-0001)") */
      const left = doc.page.margins.left;
      const valueX = left + 130;
      const valueWidth = doc.page.width - doc.page.margins.right - valueX;
      const field = (label, value) => {
        const y = doc.y;
        doc.fontSize(10).fillColor("#555").text(label, left, y, { width: 120 });
        const labelBottom = doc.y;
        doc
          .fillColor("#000")
          .text(value === null || value === undefined || value === "" ? "-" : String(value), valueX, y, {
            width: valueWidth
          });
        doc.x = left;
        doc.y = Math.max(doc.y, labelBottom);
      };
      field("Receipt number", payment.receiptNumber);
      /* The school's calendar date (an early-morning payment is not printed as the day before) */
      field("Date", school.date(payment.paidAt));
      field("Student", `${student?.user?.firstName ?? ""} ${student?.user?.lastName ?? ""}`.trim());
      field("Admission number", student?.admissionNumber);
      field("Invoice", `${invoice.invoiceNumber} (${invoiceLabel(invoice)}, due ${school.date(invoice.dueDate)})`);
      if (invoice.kind === "STRUCTURE" || !invoice.kind) field("Installment plan", invoice.plan?.name);
      field("Payment method", methodText(payment));
      /* An online payment: the gateway's id, to match it with the gateway's records (N7) */
      if (payment.gatewayPaymentId) field("Gateway payment ID", payment.gatewayPaymentId);

      doc.moveDown();
      drawReceiptLines(doc, invoice.lines, format);
      doc.moveDown(0.5);

      field("Gross", format(invoice.subtotal));
      if (concessions.length) {
        field("Concessions applied", concessions.map(c => `${c.name} (- ${format(c.amount)})`).join(", "));
      }
      if (toMinor(invoice.lateFee)) field("Late fee", format(invoice.lateFee));
      if (invoice.lateFeeWaivedAt) {
        field("Late fee waived", `${format(invoice.lateFeeWaivedAmount)} (${invoice.lateFeeWaiverReason ?? ""})`);
      }
      field("Invoice total", format(invoice.total));

      doc.moveDown();
      doc
        .fontSize(13)
        .fillColor("#000")
        .text(`Amount received: ${format(payment.amount)}`);
      if (toMinor(payment.excessAmount)) {
        doc.fontSize(10).text(`Applied to this invoice: ${format(applied)}`);
        doc.text(`Kept as credit for later fees: ${format(payment.excessAmount)}`);
      }
      doc
        .fontSize(10)
        .fillColor("#555")
        .text(`Invoice balance after this payment: ${format(payment.balanceAfter ?? invoice.balance)}`);
      /* Refunds have their own receipts; this one says that money went back */
      if (toMinor(payment.refundedAmount)) {
        doc.text(`Refunded from this payment since: ${format(payment.refundedAmount)} (see the refund receipts)`);
      }
      doc
        .moveDown(3)
        .fontSize(8)
        .text("This is a computer-generated receipt and needs no signature.", { align: "center" });
    });

    return { buffer, fileName: payment.receiptNumber };
  }
};
