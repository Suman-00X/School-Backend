import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* Students and parents raise helpdesk tickets and follow their own (employees do it at
   /helpdesk/me, helpdesk.tickets.raise) */
export const PORTAL_HELPDESK_PERMISSIONS = definePermissions("portal.helpdesk", {
  raise: {
    roles: [ROLES.STUDENT, ROLES.PARENT],
    selfService: true,
    label: "Raise helpdesk tickets and follow their own"
  }
});
