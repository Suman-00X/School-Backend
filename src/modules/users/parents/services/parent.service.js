import { eq, inArray } from "drizzle-orm";
import { ROLES } from "../../../../common/auth/roles.js";
import { createProfileService } from "../../shared/services/profileService.factory.js";
import { nextParentCode } from "../../shared/utils/codes.util.js";
import { parents } from "../models/parent.schema.js";
import { parentRepository } from "../repositories/parent.repository.js";
import { parentFields } from "./parentFields.service.js";
import { personNameSort } from "../../shared/utils/sort.util.js";
import { viewConflict } from "../../shared/utils/fields.util.js";
import { lowerOf } from "../../../../common/database/sorting.js";

const base = createProfileService({
  repository: parentRepository,
  entity: "Parent",
  codeField: "parentCode",
  nextCode: (ctx, profile, options) => nextParentCode(ctx.tenantId, undefined, options),
  sorts: {
    name: personNameSort(parents.userId),
    parentCode: lowerOf(parents.parentCode),
    createdAt: parents.createdAt
  }
});

/* Reads answer with the fields the caller may see (parentFields, AR-C2A-1) */
const shown = async (ctx, row) => parentFields.view(row, await parentFields.accessOf(ctx));

export const parentService = {
  ...base,

  /* A list never carries the sensitive fields (read one record at a time, audited) */
  list: async (ctx, query) => {
    const page = await base.list(ctx, query);
    return { ...page, rows: page.rows.map(row => parentFields.view(row, { sensitive: false })) };
  },

  getById: async (ctx, parentId) => shown(ctx, await base.getById(ctx, parentId)),

  /* options: { expectedVersion } (If-Match, AR-E1-1) */
  update: async (ctx, parentId, data, options) =>
    shown(ctx, await viewConflict(base.update(ctx, parentId, data, options), row => shown(ctx, row))),

  /* Pass { dbc: tx } to create inside a student admission */
  create: (ctx, { user, profile }, options) =>
    base.createWithAccount(ctx, { role: ROLES.PARENT, user, profile }, options),

  /* For imports: parent profiles of these accounts -> [{ id, userId }] */
  findByUserIds: (ctx, userIds) =>
    userIds.length
      ? parentRepository.findMany(ctx.tenantId, { conditions: [inArray(parents.userId, [...new Set(userIds)])] })
      : [],

  exists: (ctx, parentId) => parentRepository.exists(ctx.tenantId, [eq(parents.id, parentId)])
};
