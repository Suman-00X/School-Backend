import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { deletionService } from "../services/deletion.service.js";
import { EXPORT_JOB, exportService } from "../services/export.service.js";

/* Platform jobs (no school context: they work on suspended schools too) */
export const schoolExportJob = defineJob(EXPORT_JOB, data => exportService.run(data), { attempts: 2 });

/* Confirmed deletions whose grace period is over */
export const schoolDeletionJob = defineJob("platform.schools.deleteDue", () => deletionService.runDue(), {
  attempts: 1
});
defineSchedule("platform.schools.deleteDue.hourly", {
  job: schoolDeletionJob,
  cron: "20 * * * *",
  everyMs: 60 * 60 * 1000,
  perTenant: false
});

/* Export archives past their retention */
export const exportExpiryJob = defineJob("platform.schools.expireExports", () => exportService.expire(), {
  attempts: 2
});
defineSchedule("platform.schools.expireExports.daily", {
  job: exportExpiryJob,
  cron: "40 2 * * *",
  everyMs: 24 * 60 * 60 * 1000,
  perTenant: false
});
