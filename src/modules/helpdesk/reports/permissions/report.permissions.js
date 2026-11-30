import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { HELPDESK_MANAGERS } from "../../shared/constants/helpdesk.permissions.js";

export const REPORT_PERMISSIONS = definePermissions("helpdesk.reports", {
  read: { roles: HELPDESK_MANAGERS, label: "View helpdesk reports" }
});
