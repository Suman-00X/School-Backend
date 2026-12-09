import { defineJob } from "../../../../common/jobs/queue.js";
import { DELIVER_BULK_JOB, DELIVER_JOB, notificationService } from "../services/notification.service.js";

/* Email, SMS or WhatsApp messages over one channel, to a batch of people (AUD-080). Retried
   with backoff; the delivery status records each outcome, and after the last try a fallback
   order moves to its next channel. */
const ATTEMPTS = 4;
const run = (data, info) => notificationService.deliverBatch(data, { ...info, attempts: ATTEMPTS });

export const deliverJob = defineJob(DELIVER_JOB, run, { attempts: ATTEMPTS, backoffMs: 30_000 });

/* The same for large sends, behind every job without a priority (alerts, receipts) */
export const deliverBulkJob = defineJob(DELIVER_BULK_JOB, run, {
  attempts: ATTEMPTS,
  backoffMs: 30_000,
  priority: 10
});
