import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";
import { GENDERS, USER_STATUSES } from "../../shared/constants/user.constants.js";

/* What /api/v1/users answers (AUD-174): an account, never its password hash */
export const Account = named(
  "Account",
  record({
    firstName: z.string(),
    middleName: z.string().nullable(),
    lastName: z.string(),
    email: z.string().nullable().describe("null: a student or parent without email; staff always have one"),
    phone: z.string().nullable(),
    phoneE164: z.string().nullable().describe("The phone as an Indian mobile number (+91XXXXXXXXXX), or null"),
    username: z.string().nullable().describe("A school-issued sign-in name (families)"),
    role: z.enum(ALL_ROLES),
    gender: z.enum(GENDERS).nullable(),
    dob: wire.date().nullable(),
    address: z.string().nullable(),
    status: z.enum(USER_STATUSES),
    passwordChangedAt: wire.dateTime().nullable(),
    lastLoginAt: wire.dateTime().nullable(),
    erasedAt: wire.dateTime().nullable().describe("The person was erased (privacy): only a placeholder name is kept"),
    hasPassword: z
      .boolean()
      .optional()
      .describe("Can sign in with a password (lists and single reads; also one stored by a seed or import)")
  })
);

export const AccountRoleChange = named(
  "AccountRoleChange",
  Account.extend({
    previousRole: z.enum(ALL_ROLES),
    profile: z
      .string()
      .describe('What happened to the profile: "kept", "staff profile created" or "teacher profile created"')
  })
);

export const accountResponses = {
  one: Account,
  many: z.array(Account),
  roleChange: AccountRoleChange,
  removed: z.null()
};
