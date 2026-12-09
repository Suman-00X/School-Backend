import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { attendanceResponses } from "../../../academics/attendance/index.js";
import { calendarResponses } from "../../../academics/calendar/index.js";
import { timetableResponses } from "../../../academics/timetable/index.js";
import { FamilyAttendanceAlerts, FamilyOverviewStudent } from "./overview.responses.js";

/* What /api/v1/me answers about school life (AUD-174): the same shapes as the staff views */

/* GET /me/teaching/sections: the current year's sections a teacher teaches or leads */
export const TeachingSection = named(
  "TeachingSection",
  z.object({
    sectionId: wire.id(),
    /* "Class 6-A" */
    section: z.string(),
    isClassTeacher: z.boolean(),
    isDeputyClassTeacher: z.boolean(),
    subjectIds: z.array(wire.id())
  })
);

export const learningResponses = {
  students: z.array(FamilyOverviewStudent),
  attendanceAlerts: FamilyAttendanceAlerts,
  timetable: timetableResponses.section,
  attendance: attendanceResponses.student,
  calendar: calendarResponses.many,
  teacherTimetable: timetableResponses.teacher,
  teacherSections: z.array(TeachingSection)
};
