import { defineJob, defineSchedule } from "../../../../common/jobs/queue.js";
import { runDailyCirculation } from "../services/dailyCirculation.service.js";

/* Once a day: accrue late fines, due-soon and overdue reminders (each sent once) */
export const dailyCirculationJob = defineJob("library.dailyCirculation", runDailyCirculation, { attempts: 2 });

defineSchedule("library.dailyCirculation.daily", {
  job: dailyCirculationJob,
  /* The school's own local time (AUD-089) */
  localTime: "09:30"
});
