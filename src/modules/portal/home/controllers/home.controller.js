import { ok } from "../../../../common/http/responses.js";
import { homeCountsService } from "../services/homeCounts.service.js";

export const homeController = {
  counts: async (req, res) =>
    ok(
      res,
      await homeCountsService.counts(req.context, { academicYearId: req.get("X-Academic-Year-Id") }),
      "Counts retrieved successfully"
    )
};
