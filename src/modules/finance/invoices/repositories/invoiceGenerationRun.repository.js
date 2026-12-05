import { desc, eq } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { invoiceGenerationRuns } from "../models/invoiceGenerationRun.schema.js";

export const invoiceGenerationRunRepository = {
  ...createRepository({
    table: invoiceGenerationRuns,
    queryKey: "invoiceGenerationRuns",
    orderBy: desc(invoiceGenerationRuns.createdAt)
  }),

  /* The run, locked for the rest of the transaction (one batch at a time), or null */
  lockById: async (tenantId, runId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(invoiceGenerationRuns)
      .where(scoped(invoiceGenerationRuns, tenantId, eq(invoiceGenerationRuns.id, runId)))
      .for("update");
    return row ?? null;
  }
};

/* For lists: a run without its student list */
export const invoiceGenerationRunSummaryRepository = createRepository({
  table: invoiceGenerationRuns,
  queryKey: "invoiceGenerationRuns",
  hiddenColumns: ["studentIds"],
  orderBy: desc(invoiceGenerationRuns.createdAt)
});
