import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { EMPLOYMENT_TYPES } from "../../shared/constants/user.constants.js";
import { UserSummary } from "../../shared/validators/user.responses.js";

/* What /api/v1/users/staff answers (AUD-174) */
export const StaffProfile = named(
  "StaffProfile",
  record({
    userId: wire.id(),
    employeeCode: z.string(),
    designation: z.string().nullable(),
    department: z.string().nullable(),
    qualification: z.string().nullable(),
    joiningDate: wire.date().nullable(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable(),
    bloodGroup: z.string().nullable(),
    description: z.string().nullable()
  }).describe("A staff member's profile without the account (what an edit answers)")
);

export const StaffMember = named("StaffMember", StaffProfile.extend({ user: UserSummary }));

export const staffResponses = {
  one: StaffMember,
  many: z.array(StaffMember),
  profile: StaffProfile,
  removed: z.null()
};
