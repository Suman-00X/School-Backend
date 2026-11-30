import { and, desc, eq, inArray } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { buildPageMeta } from "../../../../common/utils/pagination.util.js";
import { users } from "../models/user.schema.js";

/* Deactivated accounts of a school (is_active = false), plus conditions */
const deactivated = (tenantId, ...conditions) =>
  and(eq(users.tenantId, tenantId), eq(users.isActive, false), ...conditions);
const NO_HASH = { passwordHash: false };

const base = createRepository({
  table: users,
  queryKey: "users",
  hiddenColumns: ["passwordHash"]
});

export const userRepository = {
  ...base,

  /* Sign-in only: the account with its password hash and lockout state */
  findCredentials: async (tenantId, email) => {
    const [user] = await db
      .select()
      .from(users)
      .where(scoped(users, tenantId, eq(users.email, email)))
      .limit(1);
    return user ?? null;
  },

  findCredentialsById: async (tenantId, userId) => {
    const [user] = await db
      .select()
      .from(users)
      .where(scoped(users, tenantId, eq(users.id, userId)))
      .limit(1);
    return user ?? null;
  },

  recordLogin: (tenantId, userId, extra = {}) =>
    db
      .update(users)
      .set({ lastLoginAt: new Date(), ...extra })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, userId))),

  setPasswordHash: (tenantId, userId, passwordHash, { dbc = db } = {}) =>
    dbc
      .update(users)
      .set({ passwordHash, passwordChangedAt: new Date() })
      .where(scoped(users, tenantId, eq(users.id, userId))),

  /* Every account that can still sign in, whatever its status (the login directory) */
  listSignInEmails: tenantId =>
    db.select({ userId: users.id, email: users.email }).from(users).where(scoped(users, tenantId)),

  /* Accounts by id, deactivated ones included (never the password hash) */
  findAnyByIds: (tenantId, userIds, { dbc = db } = {}) =>
    dbc.query.users.findMany({
      where: and(eq(users.tenantId, tenantId), inArray(users.id, userIds)),
      columns: NO_HASH
    }),

  /* Deactivated accounts, newest change first -> { rows, meta } */
  listDeactivated: async (tenantId, { page = 1, limit = 20, conditions = [] } = {}) => {
    const where = deactivated(tenantId, ...conditions);
    const [rows, total] = await Promise.all([
      db.query.users.findMany({
        where,
        columns: NO_HASH,
        orderBy: desc(users.updatedAt),
        limit,
        offset: (page - 1) * limit
      }),
      db.$count(users, where)
    ]);
    return { rows, meta: buildPageMeta(page, limit, total) };
  },

  /* A deactivated account by id or email, or null */
  findDeactivated: async (tenantId, condition) =>
    (await db.query.users.findFirst({ where: deactivated(tenantId, condition), columns: NO_HASH })) ?? null,

  /* Deactivated -> active again -> the account, or null when it was not deactivated */
  restore: async (tenantId, userId, { dbc = db } = {}) => {
    const [row] = await dbc
      .update(users)
      .set({ isActive: true, status: "ACTIVE" })
      .where(deactivated(tenantId, eq(users.id, userId)))
      .returning();
    if (!row) return null;
    const { passwordHash: _hash, ...account } = row;
    return account;
  }
};
