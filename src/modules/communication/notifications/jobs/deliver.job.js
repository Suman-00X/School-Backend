import { defineJob } from "../../../../common/jobs/queue.js";
import { DELIVER_JOB, notificationService } from "../services/notification.service.js";

/* One email, SMS or WhatsApp message. Retried with backoff; the delivery status records the
   outcome, and after the last try a fallback order moves to its next channel. */
const ATTEMPTS = 4;
export const deliverJob = defineJob(
  DELIVER_JOB,
  (data, info) => notificationService.deliver(data, { ...info, attempts: ATTEMPTS }),
  { attempts: ATTEMPTS, backoffMs: 30_000 }
);
