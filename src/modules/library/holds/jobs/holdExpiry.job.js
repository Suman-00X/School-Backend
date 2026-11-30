import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { holdService } from "../services/hold.service.js";

/* Expire uncollected and unwanted holds once a day; kept copies move down the queue */
export const holdExpiryJob = defineJob("library.holdExpiry", () => holdService.expireHolds(), { attempts: 2 });

defineSchedule("library.holdExpiry.daily", {
  job: holdExpiryJob,
  /* The school's own local time (AUD-089) */
  localTime: "06:00"
});
