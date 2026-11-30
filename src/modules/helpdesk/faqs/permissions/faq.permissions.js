import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { HELPDESK_MANAGERS } from "../../shared/constants/helpdesk.permissions.js";

/* Helpdesk managers and admins write the FAQs (drafts included). Everyone reads the published
   ones for their group with the raiser routes (/helpdesk/me/faqs, /me/helpdesk/faqs). */
export const FAQ_PERMISSIONS = definePermissions("helpdesk.faqs", {
  manage: { roles: HELPDESK_MANAGERS, label: "Write and publish helpdesk FAQs" }
});
