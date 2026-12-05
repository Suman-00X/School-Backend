import { defineJob } from "../../../../common/jobs/queue.js";
import { GENERATE_INVOICES_JOB, invoiceIssuingService } from "../services/invoiceIssuing.service.js";

/* A queued bulk invoice generation (AUD-021). Retried: each attempt resumes after the run's
   last committed batch; after the last attempt the run is marked FAILED. */
const ATTEMPTS = 3;
export const invoiceGenerationJob = defineJob(
  GENERATE_INVOICES_JOB,
  (data, { attempt }) => invoiceIssuingService.runGeneration(data, { final: attempt >= ATTEMPTS }),
  { attempts: ATTEMPTS, backoffMs: 10_000 }
);
