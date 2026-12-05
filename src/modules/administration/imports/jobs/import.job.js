import { defineJob } from "../../../../common/jobs/queue.js";
import { importService } from "../services/import.service.js";

/* Imports are not retried automatically: a failed import can be re-run by uploading the file
   again, and rows already imported are skipped. */
export const importJob = defineJob("administration.runImport", importService.run, { attempts: 1 });

/* Imports queued under the earlier name before an upgrade still run */
defineJob("administration.importStudents", importService.run, { attempts: 1 });
