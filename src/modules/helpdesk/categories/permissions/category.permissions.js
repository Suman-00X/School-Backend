import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { CATEGORY_REMOVERS, EMPLOYEES, HELPDESK_MANAGERS } from "../../shared/constants/helpdesk.permissions.js";

/* Helpdesk managers (and admins) create categories and edit them: handlers, who may raise,
   anonymity, order, enabled (owner decision 2026-12-05). Only admins remove one. Employees read them (handlers filter their queue
   by category). Raisers see the categories they may use through /helpdesk/me and the portal. */
export const CATEGORY_PERMISSIONS = definePermissions("helpdesk.categories", {
  create: { roles: HELPDESK_MANAGERS, label: "Create helpdesk categories" },
  remove: { roles: CATEGORY_REMOVERS, adminOnly: true, label: "Remove helpdesk categories" },
  manage: { roles: HELPDESK_MANAGERS, label: "Set up helpdesk categories and their handlers" },
  read: { roles: EMPLOYEES, label: "View helpdesk categories" }
});
