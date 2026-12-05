import { definePermissions } from "../../../../common/auth/authorize.middleware.js";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";

/* /files keeps three kinds of records (AR-C2A-2): the school's general documents (every staff
   role), student documents and photos (the office and management) and staff documents
   (administrators and HR). `read` reaches the endpoints and the general documents; the other
   two add their owner type to what the caller lists, opens, downloads and deletes. */
export const FILE_PERMISSIONS = definePermissions("files.documents", {
  /* The principal uploads too (D-33; owner decision 2026-12-05); deleting stays with the office */
  upload: { roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF], label: "Upload documents" },
  read: { roles: ROLE_GROUPS.STAFF_ROLES, label: "View the school's general documents" },
  readStudent: {
    roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF],
    label: "View and download student documents and photos"
  },
  readStaff: { roles: [ROLES.ADMIN, ROLES.HR_MANAGER], label: "View and download staff documents" },
  remove: ROLE_GROUPS.OFFICE,
  /* Identity, address, birth and medical papers (and untyped older documents), on top of the
     owner type's read permission: never module managers (AUD-067) */
  readRestricted: {
    roles: [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.STAFF],
    label: "View identity, address, birth and medical documents"
  }
});
