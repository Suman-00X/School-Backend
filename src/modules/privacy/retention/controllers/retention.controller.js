import { ok, paginated } from "../../../../common/http/responses.js";
import { retentionService } from "../services/retention.service.js";

export const retentionController = {
  listRuns: async (req, res) =>
    paginated(res, await retentionService.listRuns(req.context, req.query), "Retention purges retrieved successfully"),

  run: async (req, res) => {
    const runs = await retentionService.purge(req.context, { ...req.body, trigger: "MANUAL" });
    const removed = runs.reduce((sum, run) => sum + run.removed, 0);
    const failed = runs.filter(run => run.error).length;
    return ok(
      res,
      runs,
      `Retention purge done: ${removed} record(s) removed${failed ? `; ${failed} class(es) failed` : ""}`
    );
  }
};
