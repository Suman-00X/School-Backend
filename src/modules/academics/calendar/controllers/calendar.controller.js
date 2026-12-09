import { createCrudController } from "../../../../common/crud/crudController.js";
import { ok } from "../../../../common/http/responses.js";
import { calendarService } from "../services/calendar.service.js";
import { plural } from "../../../../common/utils/format.util.js";

const crud = createCrudController(calendarService, {
  singular: "Calendar event",
  plural: "Calendar events",
  idParam: "eventId"
});

export const calendarController = {
  ...crud,

  workingDays: async (req, res) => {
    const result = await calendarService.workingDays(
      req.context,
      req.context.academicYear,
      req.query.from,
      req.query.to
    );
    return ok(
      res,
      { ...result, count: result.workingDays.length },
      `${plural(result.workingDays.length, "working day")} between ${result.from} and ${result.to}`
    );
  }
};
