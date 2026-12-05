import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* Role sets reused by every helpdesk submodule's permissions */
/* The helpdesk has its own module administrator (an add-on like HR, D-89): the helpdesk
   manager and admins run it (every ticket, setup, FAQs, reports). The principal is not a
   manager by role: they can be a category's handler, or be given the module (access). */
export const HELPDESK_MANAGERS = [ROLES.ADMIN, ROLES.HELPDESK_MANAGER];
/* Removing a category stays the administrator's (adminOnly: not even the owner); creating
   and editing are the helpdesk managers' too (owner decision 2026-12-05) */
export const CATEGORY_REMOVERS = [ROLES.ADMIN];
/* Any employee can be made a category's handler; the service checks they are one */
export const EMPLOYEES = ROLE_GROUPS.ALL_EMPLOYEES;
