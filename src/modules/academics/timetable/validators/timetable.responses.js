import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { periods } from "../models/period.schema.js";
import { timetableSlots } from "../models/timetableSlot.schema.js";

/* What /api/v1/academics/periods and /academics/timetable answer (AUD-174). Times are
   "08:30:00"; weekday is ISO, 1 = Monday … 7 = Sunday */
export const Period = named("Period", tableRow(periods));

export const TimetableSlot = named("TimetableSlot", tableRow(timetableSlots));

const GridPeriod = named(
  "TimetableGridPeriod",
  Period.pick({ id: true, periodNumber: true, name: true, startTime: true, endTime: true, isBreak: true })
);

/* One lesson of a weekly grid */
export const TimetableGridSlot = named(
  "TimetableGridSlot",
  z.object({
    id: wire.id(),
    period: Period.pick({ id: true, periodNumber: true, name: true, startTime: true, endTime: true }),
    subject: z.object({ id: wire.id(), subjectName: z.string(), subjectCode: z.string() }).nullable(),
    teacher: z.object({ id: wire.id(), name: z.string() }).nullable(),
    /* "Class 6-A" */
    section: z.object({ id: wire.id(), name: z.string() }).nullable(),
    room: z.string().nullable(),
    /* The lesson's version (If-Match when editing it) */
    updatedAt: wire.dateTime()
  })
);

/* The weekly grid (weekly off days left out) */
export const timetableGrid = {
  periods: z.array(GridPeriod),
  days: z.array(z.object({ weekday: z.number().int(), name: z.string(), slots: z.array(TimetableGridSlot) }))
};

export const SectionTimetable = named(
  "SectionTimetable",
  z.object({ section: z.object({ id: wire.id(), name: z.string() }), academicYearId: wire.id(), ...timetableGrid })
);

export const TeacherTimetable = named(
  "TeacherTimetable",
  z.object({ teacherId: wire.id(), academicYearId: wire.id(), weeklyLessons: z.number().int(), ...timetableGrid })
);

export const timetableResponses = {
  period: Period,
  periods: z.array(Period),
  slot: TimetableSlot,
  /* Removing a lesson cancels the substitution plans made for it */
  slotRemoved: z.object({ substitutionsCancelled: z.number().int() }),
  section: SectionTimetable,
  teacher: TeacherTimetable,
  removed: z.null()
};
