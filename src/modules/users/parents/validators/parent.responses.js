import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { UserSummary } from "../../shared/validators/user.responses.js";

/* What /api/v1/users/parents answers (AUD-174). Occupation, income and notes come only on a
   single record (or a create) and only with users.parents.readSensitive: absent otherwise */
export const ParentProfile = named(
  "ParentProfile",
  record({
    userId: wire.id(),
    parentCode: z.string(),
    occupation: z.string().nullable().optional(),
    annualIncome: z.string().nullable().optional().describe('An amount as text, e.g. "1200000.00"'),
    description: z.string().nullable().optional()
  }).describe("A parent's profile without the account (what an edit answers)")
);

export const Parent = named("Parent", ParentProfile.extend({ user: UserSummary }));

export const parentResponses = {
  one: Parent,
  many: z.array(Parent),
  profile: ParentProfile
};
