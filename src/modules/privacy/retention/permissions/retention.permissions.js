import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

export const RETENTION_PERMISSIONS = definePermissions("privacy.retention", {
  read: { roles: ROLE_GROUPS.MANAGEMENT, label: "View the retention purge history" },
  run: { roles: [ROLES.ADMIN], adminOnly: true, label: "Run the retention purge now" }
});
