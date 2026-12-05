/* Refund events: their names and what is published when a refund is requested, decided or settled */
import { publish } from "../../../../common/events/events.js";

export const REFUND_PROCESSED = "finance.refund.processed";
/* A request waits for an administrator */
export const REFUND_REQUESTED = "finance.refund.requested";
/* An administrator approved or rejected someone else's request */
export const REFUND_DECIDED = "finance.refund.decided";

export const notice = refund => ({
  tenantId: refund.tenantId,
  refundId: refund.id,
  paymentId: refund.paymentId,
  invoiceId: refund.invoiceId,
  studentId: refund.studentId
});

export const announce = refund => publish(REFUND_PROCESSED, notice(refund));

/* A refund the gateway confirmed later (job or webhook): tell the family, and the requester */
export const afterSettle = async refund => {
  if (refund.requestedBy && refund.approvedBy !== refund.requestedBy) await publish(REFUND_DECIDED, notice(refund));
  if (refund.status === "PROCESSED") await announce(refund);
};

export const afterCreate = async refund => {
  if (refund.status === "REQUESTED") await publish(REFUND_REQUESTED, notice(refund));
  if (refund.status === "PROCESSED") await announce(refund);
};
