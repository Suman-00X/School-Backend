import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* Staff records: the administrator and the HR manager (owner decision 2026-12-05). The HR
   manager never adds, edits or deactivates an administrator, principal or HR manager, and
   changing a role stays with the administrator (users.accounts.changeRole). */
const STAFF_RECORD_KEEPERS = [ROLES.ADMIN, ROLES.HR_MANAGER];

export const STAFF_PERMISSIONS = definePermissions("users.staff", {
  create: STAFF_RECORD_KEEPERS,
  read: STAFF_RECORD_KEEPERS,
  update: STAFF_RECORD_KEEPERS,
  deactivate: { roles: STAFF_RECORD_KEEPERS, label: "Deactivate staff accounts" }
});
