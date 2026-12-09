import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { CALENDAR_EVENT_TYPES } from "../../shared/constants/academic.constants.js";
import { calendarEvents } from "../models/calendarEvent.schema.js";

/* What /api/v1/academics/calendar answers (AUD-174) */
export const CalendarEvent = named("CalendarEvent", tableRow(calendarEvents));

/* GET /working-days: the school days between two dates and why the others are closed */
export const WorkingDays = named(
  "WorkingDays",
  z.object({
    from: wire.date(),
    to: wire.date(),
    workingDays: z.array(wire.date()),
    closedDays: z.array(
      z.object({
        date: wire.date(),
        reason: z.enum(["WEEKLY_OFF", ...CALENDAR_EVENT_TYPES]),
        /* The closing event's title (not on weekly off days) */
        title: z.string().optional()
      })
    ),
    count: z.number().int()
  })
);

export const calendarResponses = {
  one: CalendarEvent,
  many: z.array(CalendarEvent),
  workingDays: WorkingDays,
  removed: z.null()
};
