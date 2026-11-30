import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* The office records what parents decided; management and the office see every student's status */
export const CONSENT_PERMISSIONS = definePermissions("privacy.consents", {
  read: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF], label: "View students' consent records" },
  record: { roles: ROLE_GROUPS.OFFICE, label: "Record a parent's consent or withdrawal" }
});
