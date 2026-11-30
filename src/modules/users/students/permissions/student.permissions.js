import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* Need-to-know (AR-C2A-1, docs/ROLE_PERMISSIONS.md):
   - read: the directory every employee needs to name a student (codes, name, class);
     teachers see the students of their own sections only (teachingScope)
   - readContact / readParents: the student's and the family's contact details, for those
     who deal with the family (office, management, fees, the child's teachers, transport, hostel)
   - readSensitive: category, religion, blood group, PEN/APAAR, mother tongue, notes: the office
     and management only. A school can change these lists (Administration > Access > Role policies). */
const FAMILY_CONTACT = [
  ROLES.ADMIN,
  ROLES.PRINCIPAL,
  ROLES.STAFF,
  ROLES.ACCOUNTANT,
  ROLES.TEACHER,
  ROLES.TRANSPORT_MANAGER,
  ROLES.HOSTEL_MANAGER
];

export const STUDENT_PERMISSIONS = definePermissions("users.students", {
  admit: ROLE_GROUPS.OFFICE,
  read: { roles: ROLE_GROUPS.ALL_EMPLOYEES, label: "View the student directory (name, codes, class)" },
  readContact: { roles: FAMILY_CONTACT, label: "View students' email and phone" },
  readSensitive: {
    roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF],
    label: "View students' sensitive details (category, religion, blood group, PEN, APAAR id, mother tongue, notes)"
  },
  update: ROLE_GROUPS.OFFICE,
  readParents: { roles: FAMILY_CONTACT, label: "View a student's parents and their contact details" },
  manageParents: ROLE_GROUPS.OFFICE
});
