import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { STUDENT_LEAVE_SESSIONS, STUDENT_LEAVE_STATUSES } from "../constants/studentLeave.constants.js";
import { studentLeaveRequests } from "../models/studentLeave.schema.js";

/* What /api/v1/academics/student-leaves and the family portal's leave pages answer (AUD-174) */
const LeavePerson = z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() });

const leaveFields = {
  student: z
    .object({
      id: wire.id(),
      admissionNumber: z.string(),
      studentCode: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    })
    .nullable(),
  section: z
    .object({ id: wire.id(), sectionName: z.string(), class: z.object({ id: wire.id(), className: z.string() }) })
    .nullable(),
  requester: LeavePerson.nullable(),
  decider: LeavePerson.nullable(),
  canceller: LeavePerson.nullable()
};

/* The class teacher's view */
export const StudentLeave = named(
  "StudentLeave",
  tableRow(studentLeaveRequests).extend({ ...leaveFields, canDecide: z.boolean() })
);

/* POST /:requestId/decision: with the attendance marks the approval excused */
export const StudentLeaveDecision = named(
  "StudentLeaveDecision",
  StudentLeave.extend({ excusedMarks: z.number().int() })
);

/* GET /on-leave: a section's students on leave on a day (registers show them) */
export const StudentOnLeave = named(
  "StudentOnLeave",
  z.object({
    requestId: wire.id(),
    studentId: wire.id(),
    status: z.enum(STUDENT_LEAVE_STATUSES),
    session: z.enum(STUDENT_LEAVE_SESSIONS),
    reasonCategory: z.string(),
    fromDate: wire.date(),
    toDate: wire.date()
  })
);

/* The family's view */
export const FamilyStudentLeave = named(
  "FamilyStudentLeave",
  tableRow(studentLeaveRequests).extend({ ...leaveFields, canCancel: z.boolean() })
);

export const studentLeaveResponses = {
  one: StudentLeave,
  many: z.array(StudentLeave),
  decision: StudentLeaveDecision,
  onLeave: z.array(StudentOnLeave),
  family: FamilyStudentLeave,
  familyMany: z.array(FamilyStudentLeave)
};
