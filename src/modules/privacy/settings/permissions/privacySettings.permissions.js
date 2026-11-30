import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

export const PRIVACY_SETTINGS_PERMISSIONS = definePermissions("privacy.settings", {
  read: { roles: ROLE_GROUPS.MANAGEMENT, label: "View privacy settings and the retention schedule" },
  update: { roles: [ROLES.ADMIN], adminOnly: true, label: "Change privacy settings and the retention schedule" }
});
