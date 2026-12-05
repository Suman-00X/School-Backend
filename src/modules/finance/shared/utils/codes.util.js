import { nextCode, pad, takeSequenceRange } from "../../../../common/sequences/sequence.service.js";
import { toYearYY } from "../../../../common/utils/date.util.js";

/* INV26-000001: invoices numbered per school per academic-year start */
export const nextInvoiceNumber = (tenantId, yearStartDate, options) => {
  const yy = toYearYY(yearStartDate);
  return nextCode(tenantId, `INVOICE-${yy}`, n => `INV${yy}-${pad(n, 6)}`, options);
};

/* `count` invoice numbers at once, in order (bulk issuing): the same numbers nextInvoiceNumber
   would give one by one */
export const nextInvoiceNumbers = async (tenantId, yearStartDate, count, options) => {
  if (!count) return [];
  const yy = toYearYY(yearStartDate);
  const first = await takeSequenceRange(tenantId, `INVOICE-${yy}`, count, options);
  return Array.from({ length: count }, (_, i) => `INV${yy}-${pad(first + i, 6)}`);
};

/* RCPT26-000001: receipts for successful payments */
export const nextReceiptNumber = (tenantId, yearStartDate, options) => {
  const yy = toYearYY(yearStartDate);
  return nextCode(tenantId, `RECEIPT-${yy}`, n => `RCPT${yy}-${pad(n, 6)}`, options);
};

/* RFND26-000001: money paid back from a payment */
export const nextRefundNumber = (tenantId, yearStartDate, options) => {
  const yy = toYearYY(yearStartDate);
  return nextCode(tenantId, `REFUND-${yy}`, n => `RFND${yy}-${pad(n, 6)}`, options);
};
