import { ok, paginated } from "../../../../common/http/responses.js";
import { retentionService } from "../services/retention.service.js";
import { plural } from "../../../../common/utils/format.util.js";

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
      `Retention purge done: ${plural(removed, "record")} removed${failed ? `; ${plural(failed, "class", "classes")} failed` : ""}`
    );
  }
};
