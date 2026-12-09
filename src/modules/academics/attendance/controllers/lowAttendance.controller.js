import { ok } from "../../../../common/http/responses.js";
import { lowAttendanceService } from "../services/lowAttendance.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const lowAttendanceController = {
  list: async (req, res) => {
    const result = await lowAttendanceService.list(req.context, req.query);
    const message = result.total
      ? `${plural(result.total, "student")} ${result.total === 1 ? "is" : "are"} below ${result.threshold}% attendance this year`
      : `No student is below ${result.threshold}% attendance this year`;
    return ok(res, result, message);
  }
};
