import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { EMPLOYMENT_TYPES } from "../../shared/constants/user.constants.js";
import { UserSummary } from "../../shared/validators/user.responses.js";

/* What /api/v1/users/teachers answers (AUD-174) */
export const TeacherProfile = named(
  "TeacherProfile",
  record({
    userId: wire.id(),
    employeeCode: z.string(),
    qualification: z.string().nullable(),
    department: z.string().nullable(),
    designation: z.string().nullable(),
    experienceYears: z.number().int().nullable(),
    joiningDate: wire.date().nullable(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable(),
    bloodGroup: z.string().nullable(),
    description: z.string().nullable()
  }).describe("A teacher's profile without the account (what an edit answers)")
);

export const Teacher = named("Teacher", TeacherProfile.extend({ user: UserSummary }));

export const teacherResponses = {
  one: Teacher,
  many: z.array(Teacher),
  profile: TeacherProfile
};
