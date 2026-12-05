import { and, eq, inArray } from "drizzle-orm";
import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";
import { forbidden, notFound } from "../../../../common/http/errors.js";
import { accountService } from "../../accounts/index.js";
import { db } from "../../../../common/database/postgres.js";
import { users } from "../../accounts/models/user.schema.js";
import { createProfileService } from "../../shared/services/profileService.factory.js";
import { nextStaffCode } from "../../shared/utils/codes.util.js";
import { staffMembers } from "../models/staffMember.schema.js";
import { staffMemberRepository } from "../repositories/staffMember.repository.js";
import { personNameSort } from "../../shared/utils/sort.util.js";
import { lowerOf } from "../../../../common/database/sorting.js";

const base = createProfileService({
  repository: staffMemberRepository,
  entity: "Staff member",
  codeField: "employeeCode",
  nextCode: (ctx, profile, options) => nextStaffCode(ctx.tenantId, profile.joiningDate, options),
  sorts: {
    name: personNameSort(staffMembers.userId),
    employeeCode: lowerOf(staffMembers.employeeCode),
    designation: lowerOf(staffMembers.designation),
    department: lowerOf(staffMembers.department),
    joiningDate: staffMembers.joiningDate,
    createdAt: staffMembers.createdAt
  }
});

/* Accounts only the administrator adds, edits or deactivates (owner decision 2026-12-05): the
   HR manager keeps every other staff record */
const ADMIN_KEPT_ROLES = [ROLES.ADMIN, ROLES.PRINCIPAL, ROLES.HR_MANAGER];
const assertMayKeep = (ctx, role, action) => {
  if (ctx.role === ROLES.ADMIN || ctx.role === "SYSTEM" || !ADMIN_KEPT_ROLES.includes(role)) return;
  throw forbidden(`Only an administrator can ${action} an administrator, principal or HR manager`);
};

export const staffService = {
  ...base,

  /* ?role=PRINCIPAL filters by the account's role; ?search= the name, email, phone or code. A
     staff member who became a teacher keeps the profile (documents, HR) but is listed among
     teachers, not here (AR-C2A-3). */
  list: (ctx, { page, limit, sort, search, role }) =>
    base.list(ctx, { page, limit, sort, search }, [
      inArray(
        staffMembers.userId,
        db
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.tenantId, ctx.tenantId),
              role ? eq(users.role, role) : inArray(users.role, ROLE_GROUPS.STAFF_ROLES)
            )
          )
      )
    ]),

  /* options: { code } an employee code kept by an import (AUD-031) */
  create: (ctx, { role, user, profile }, options) => {
    assertMayKeep(ctx, role, "add");
    return base.createWithAccount(ctx, { role, user, profile }, options);
  },

  update: async (ctx, staffId, data, options) => {
    const member = await base.getById(ctx, staffId);
    assertMayKeep(ctx, member.user?.role, "edit");
    return base.update(ctx, staffId, data, options);
  },

  /* The staff member's account is deactivated (as DELETE /users/:userId does); the record,
     documents and HR history stay */
  deactivate: async (ctx, staffId) => {
    const member = await base.getById(ctx, staffId);
    if (!ROLE_GROUPS.STAFF_ROLES.includes(member.user?.role)) throw notFound("Staff member");
    assertMayKeep(ctx, member.user.role, "deactivate");
    return accountService.deactivate(ctx, member.userId);
  }
};
