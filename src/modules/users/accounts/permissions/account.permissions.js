import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

export const ACCOUNT_PERMISSIONS = definePermissions("users.accounts", {
  read: ROLE_GROUPS.MANAGEMENT,
  update: [ROLES.ADMIN],
  deactivate: [ROLES.ADMIN],
  /* Account lifecycle (AR-C2A-3) */
  restore: { roles: [ROLES.ADMIN], label: "Restore deactivated accounts" },
  changeRole: { roles: [ROLES.ADMIN], label: "Change an employee's role" }
});
