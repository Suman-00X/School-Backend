import env from "../../../../common/config/env.config.js";
import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { platformMessagingRepository } from "../repositories/platformMessaging.repository.js";

/* Platform housekeeping: delivery receipts older than MESSAGE_RECEIPT_RETENTION_DAYS go */
export const pruneReceiptsJob = defineJob("communication.pruneMessageReceipts", async () => ({
  removed: await platformMessagingRepository.pruneReceipts(env.messaging.receiptRetentionDays)
}));

defineSchedule("communication.pruneMessageReceipts", {
  job: pruneReceiptsJob,
  cron: "40 2 * * *",
  everyMs: 24 * 60 * 60 * 1000,
  perTenant: false
});
