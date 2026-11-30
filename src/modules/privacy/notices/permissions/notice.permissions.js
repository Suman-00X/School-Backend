import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

export const NOTICE_PERMISSIONS = definePermissions("privacy.notices", {
  read: { roles: ROLE_GROUPS.MANAGEMENT, label: "View the privacy notice versions" },
  manage: { roles: [ROLES.ADMIN], adminOnly: true, label: "Write and publish the privacy notice" }
});
