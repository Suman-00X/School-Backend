import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* First sign-in slips for students and parents (the office hands them over on paper) */
export const SLIP_PERMISSIONS = definePermissions("auth.slips", {
  issue: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF]
});
