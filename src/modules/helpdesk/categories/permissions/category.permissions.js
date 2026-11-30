import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { CATEGORY_CREATORS, EMPLOYEES, HELPDESK_MANAGERS } from "../../shared/constants/helpdesk.permissions.js";

/* Admins create and remove categories; helpdesk managers (and admins) edit them: handlers,
   who may raise, anonymity, order, enabled. Employees read them (handlers filter their queue
   by category). Raisers see the categories they may use through /helpdesk/me and the portal. */
export const CATEGORY_PERMISSIONS = definePermissions("helpdesk.categories", {
  create: { roles: CATEGORY_CREATORS, adminOnly: true, label: "Create and remove helpdesk categories" },
  manage: { roles: HELPDESK_MANAGERS, label: "Set up helpdesk categories and their handlers" },
  read: { roles: EMPLOYEES, label: "View helpdesk categories" }
});
