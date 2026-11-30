import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { retentionService } from "../services/retention.service.js";

/* The retention schedule, every school, every night (idempotent: a repeat finds less to remove) */
export const retentionPurgeJob = defineJob(
  "privacy.retentionPurge",
  ({ tenantId }) => retentionService.purge({ tenantId, role: "SYSTEM" }, { trigger: "SCHEDULE" }),
  { attempts: 2 }
);

defineSchedule("privacy.retentionPurge.nightly", {
  job: retentionPurgeJob,
  cron: "45 2 * * *",
  everyMs: 24 * 60 * 60 * 1000
});
