import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* Need-to-know (AR-C2A-1): the parent directory (names, codes, contact) is for the office,
   management and fees; occupation, annual income and notes for the office and management.
   Transport, hostel and teachers reach a child's guardians through the student
   (users.students.readParents). */
export const PARENT_PERMISSIONS = definePermissions("users.parents", {
  create: ROLE_GROUPS.OFFICE,
  read: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF, ROLES.ACCOUNTANT], label: "View the parent directory" },
  readSensitive: {
    roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF],
    label: "View parents' occupation, annual income and notes"
  },
  update: ROLE_GROUPS.OFFICE
});
