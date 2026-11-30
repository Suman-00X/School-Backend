import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLES, ROLE_GROUPS } from "../../../../common/auth/roles.js";

/* Teachers read the log of students in sections they teach, plus what they wrote themselves;
   any teacher may record (a duty teacher in the corridor). Only the author, the principal
   or an admin edits or removes an entry. Students and parents read it in the portal, never
   the staff-only entries, staff notes or follow-ups not shared with them. */
export const BEHAVIOUR_REMARK_PERMISSIONS = definePermissions("academics.behaviourRemarks", {
  read: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER], label: "View behaviour log books" },
  record: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER], label: "Write behaviour remarks" }
});

/* Follow-ups on entries: set and worked on by the staff who read the entry */
export const BEHAVIOUR_FOLLOW_UP_PERMISSIONS = definePermissions("academics.behaviourFollowUps", {
  read: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER], label: "View behaviour follow-ups" },
  manage: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER], label: "Set and complete behaviour follow-ups" }
});

/* The school's list of behaviour categories: teachers pick from it, management edits it */
export const BEHAVIOUR_CATEGORY_PERMISSIONS = definePermissions("academics.behaviourCategories", {
  read: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.TEACHER], label: "View behaviour categories" },
  manage: { roles: ROLE_GROUPS.MANAGEMENT, label: "Edit the school's behaviour categories" }
});
