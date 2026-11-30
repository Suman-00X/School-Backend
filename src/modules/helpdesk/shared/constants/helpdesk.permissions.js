import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* Role sets reused by every helpdesk submodule's permissions */
/* The helpdesk has its own module administrator (an add-on like HR, D-89): the helpdesk
   manager and admins run it (every ticket, setup, FAQs, reports). The principal is not a
   manager by role: they can be a category's handler, or be given the module (access). */
export const HELPDESK_MANAGERS = [ROLES.ADMIN, ROLES.HELPDESK_MANAGER];
/* Creating and removing categories stays the administrator's (adminOnly: not even the owner) */
export const CATEGORY_CREATORS = [ROLES.ADMIN];
/* Any employee can be made a category's handler; the service checks they are one */
export const EMPLOYEES = ROLE_GROUPS.ALL_EMPLOYEES;
