import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES } from "../../../../common/auth/roles.js";

/* Sender settings, template registrations (DLT, WhatsApp) and the school's message usage */
export const MESSAGING_PERMISSIONS = definePermissions("communication.messaging", {
  read: [ROLES.ADMIN, ROLES.PRINCIPAL],
  manage: [ROLES.ADMIN]
});
