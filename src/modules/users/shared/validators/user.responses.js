import { z } from "../../../../common/validation/zod.js";
import { named } from "../../../../common/openapi/responses.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";

/* The account summary every person profile embeds as `user` (AUD-174) */
export const UserSummary = named(
  "UserSummary",
  z.object({
    id: z.uuid(),
    firstName: z.string(),
    lastName: z.string(),
    /* Absent on a student for callers without users.students.readContact */
    email: z.string().nullable().optional().describe("null: a student or parent without email"),
    phone: z.string().nullable().optional(),
    username: z.string().nullable().optional().describe("A school-issued sign-in name (families)"),
    role: z.enum(ALL_ROLES)
  })
);
