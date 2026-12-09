import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { ADMISSION_TYPES } from "../../../academics/shared/index.js";
import { PARENT_RELATIONS, STUDENT_LOGIN_MODES } from "../../shared/constants/user.constants.js";
import { UserSummary } from "../../shared/validators/user.responses.js";

/* What /api/v1/users/students answers (AUD-174). The directory fields come to everyone who may
   read students; blood group to notes come only on a single record (or an admission) and only
   with users.students.readSensitive (absent otherwise, never in a list); the account's email,
   phone and username only with users.students.readContact. */
const sensitive = schema => schema.nullable().optional();

export const StudentProfile = named(
  "StudentProfile",
  record({
    userId: wire.id(),
    studentCode: z.string(),
    admissionNumber: z.string(),
    admissionDate: wire.date().nullable(),
    bloodGroup: sensitive(z.string()),
    category: sensitive(z.string()),
    religion: sensitive(z.string()),
    pen: sensitive(z.string()).describe("UDISE+ Permanent Education Number (11 digits)"),
    apaarId: sensitive(z.string()).describe("APAAR id (12 digits)"),
    apaarConsentOn: sensitive(wire.date()).describe("When the parents consented to the APAAR id"),
    motherTongue: sensitive(z.string()),
    description: sensitive(z.string()),
    noGuardianReason: sensitive(z.string()).describe(
      "Why there is no parent or guardian on record (admitted without one, AUD-136)"
    ),
    optionalDataPurgedAt: wire
      .dateTime()
      .nullable()
      .describe("When the retention purge cleared the optional data of a student who left"),
    studentLogin: z
      .enum(STUDENT_LOGIN_MODES)
      .describe("Own sign-in: CLASS follows the class's setting; ALLOWED or NONE decide for this student")
  }).describe("A student's profile without the account (what an edit answers)")
);

export const Student = named("Student", StudentProfile.extend({ user: UserSummary }));

/* A student <-> parent link */
export const StudentParentLink = named(
  "StudentParentLink",
  record({
    studentId: wire.id(),
    parentId: wire.id(),
    relation: z.enum(PARENT_RELATIONS),
    isPrimaryContact: z.boolean()
  })
);

/* GET /:studentId/parents rows: the family's names and contact details (occupation and income
   are on the parent's own record) */
export const StudentParent = named(
  "StudentParent",
  StudentParentLink.extend({
    parent: z.object({ id: wire.id(), parentCode: z.string(), user: UserSummary })
  })
);

export const StudentAdmission = named(
  "StudentAdmission",
  Student.extend({
    parents: z.array(StudentParentLink),
    /* The enrollment created in the chosen section */
    enrollment: record({
      academicYearId: wire.id(),
      studentId: wire.id(),
      sectionId: wire.id(),
      rollNumber: z.string(),
      admissionType: z.enum(ADMISSION_TYPES).nullable(),
      status: z.string(),
      description: z.string().nullable()
    })
  })
);

export const studentResponses = {
  one: Student,
  many: z.array(Student),
  profile: StudentProfile,
  admission: StudentAdmission,
  parents: z.array(StudentParent),
  parentLink: StudentParentLink,
  removed: z.null()
};
