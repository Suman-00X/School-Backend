import { ok } from "../../../../common/http/responses.js";
import { reportService } from "../services/report.service.js";

export const reportController = {
  summary: async (req, res) =>
    ok(res, await reportService.summary(req.context, req.query), "Helpdesk report retrieved successfully")
};
