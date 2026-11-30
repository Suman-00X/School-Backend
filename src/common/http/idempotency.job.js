import { defineJob, defineSchedule } from "../jobs/queue.js";
import { purgeExpiredIdempotencyKeys } from "./idempotency.js";

/* Remove expired Idempotency-Keys, every school, once a day (idempotent) */
export const idempotencyPurgeJob = defineJob(
  "framework.purgeIdempotencyKeys",
  ({ tenantId }) => purgeExpiredIdempotencyKeys(tenantId),
  { attempts: 2 }
);

defineSchedule("framework.purgeIdempotencyKeys.daily", {
  job: idempotencyPurgeJob,
  cron: "15 2 * * *",
  everyMs: 24 * 60 * 60 * 1000
});
