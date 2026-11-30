import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { refundService } from "../services/refund.service.js";

/* Every school, every 15 minutes: refunds whose gateway answer was lost are asked about again
   (same idempotency key, so never paid twice) and recorded (idempotent) */
export const paymentReconciliationJob = defineJob(
  "finance.reconcilePayments",
  async ({ tenantId }) => {
    const ctx = { tenantId, role: "SYSTEM" };
    return { refunds: await refundService.resubmitStale(ctx) };
  },
  { attempts: 2 }
);

defineSchedule("finance.reconcilePayments.quarterHourly", {
  job: paymentReconciliationJob,
  cron: "*/15 * * * *",
  everyMs: 15 * 60 * 1000
});
