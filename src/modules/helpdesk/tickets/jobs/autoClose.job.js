import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { ticketService } from "../services/ticket.service.js";

/* Resolved tickets the raiser did not reopen within the window close by themselves (hourly,
   so a ticket closes within the hour its window ends) */
export const autoCloseJob = defineJob(
  "helpdesk.autoClose",
  ({ tenantId }) => ticketService.autoClose({ tenantId, role: "SYSTEM" }),
  { attempts: 2 }
);

defineSchedule("helpdesk.autoClose.hourly", {
  job: autoCloseJob,
  cron: "20 * * * *",
  everyMs: 60 * 60 * 1000
});
