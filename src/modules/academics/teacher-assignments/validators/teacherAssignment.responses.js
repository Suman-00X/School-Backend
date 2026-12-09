import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { teacherAssignments } from "../models/teacherAssignment.schema.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";

/* What /api/v1/academics/teacher-assignments answers (AUD-174) */
export const TeacherAssignment = named("TeacherAssignment", tableRow(teacherAssignments));

export const TeacherAssignmentRow = named(
  "TeacherAssignmentRow",
  tableRow(teacherAssignments).extend({
    teacher: z.object({
      id: wire.id(),
      employeeCode: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    }),
    section: z.object({ id: wire.id(), sectionName: z.string() }),
    subject: SubjectRef
  })
);

export const teacherAssignmentResponses = {
  one: TeacherAssignment,
  many: z.array(TeacherAssignmentRow),
  removed: z.null()
};
