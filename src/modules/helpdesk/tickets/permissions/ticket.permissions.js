import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { EMPLOYEES, HELPDESK_MANAGERS } from "../../shared/constants/helpdesk.permissions.js";

/* Every employee raises tickets and follows their own (students and parents do it in the
   portal, portal.helpdesk). The queue lets any employee in; the service limits it to the
   categories they handle, plus every ticket for helpdesk managers and admins (manage). */
export const TICKET_PERMISSIONS = definePermissions("helpdesk.tickets", {
  raise: { roles: EMPLOYEES, selfService: true, label: "Raise helpdesk tickets and follow their own" },
  handle: { roles: EMPLOYEES, label: "Work the helpdesk tickets of the categories they handle" },
  manage: { roles: HELPDESK_MANAGERS, label: "See and work every helpdesk ticket" }
});
