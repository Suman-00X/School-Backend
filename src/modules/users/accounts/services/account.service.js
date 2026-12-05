import { eq, inArray } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { lowerOf } from "../../../../common/database/sorting.js";
import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import { forgetAccountState } from "../../../../common/auth/accountState.js";
import { publish } from "../../../../common/events/events.js";
import { AppError, ERROR_CODES, notFound, unprocessable } from "../../../../common/http/errors.js";
import { users } from "../models/user.schema.js";
import { userRepository } from "../repositories/user.repository.js";
import { accountMatches } from "../../shared/utils/search.util.js";
import { accountDirectory } from "./accountDirectory.service.js";

export const USER_EMAIL_CHANGED = "users.account.emailChanged";

const base = createCrudService(userRepository, {
  entity: "User",
  sorts: {
    name: [lowerOf(users.firstName), lowerOf(users.lastName)],
    email: lowerOf(users.email),
    role: users.role,
    status: users.status,
    createdAt: users.createdAt
  }
});

/* An email held by a deactivated account cannot be given to a new one (one account per email
   in a school): 409 naming the account, so the caller can offer to restore it instead (AR-C2A-3) */
const assertEmailNotDeactivated = async (ctx, email) => {
  if (!email) return;
  const held = await userRepository.findDeactivated(ctx.tenantId, eq(users.email, String(email).trim().toLowerCase()));
  if (!held) return;
  throw new AppError(
    409,
    ERROR_CODES.CONFLICT,
    `${email} belongs to a deactivated account (${held.firstName} ${held.lastName}, ${held.role}). Restore that account instead of creating a new one.`,
    [
      {
        field: "email",
        message: "belongs to a deactivated account (restore it instead)",
        reason: "DEACTIVATED_ACCOUNT",
        userId: held.id,
        role: held.role
      }
    ]
  );
};

export const accountService = {
  /* status=INACTIVE: the deactivated accounts (to restore one); otherwise active accounts */
  list: (ctx, { page, limit, sort, search, role, status }) =>
    status === "INACTIVE"
      ? userRepository.listDeactivated(ctx.tenantId, {
          page,
          limit,
          conditions: [role && eq(users.role, role), search && accountMatches(ctx.tenantId, search)].filter(Boolean)
        })
      : base.list(
          ctx,
          { page, limit, sort },
          [
            role && eq(users.role, role),
            status && eq(users.status, status),
            search && accountMatches(ctx.tenantId, search)
          ].filter(Boolean)
        ),

  /* An active account, or a deactivated one (isActive false) */
  getById: async (ctx, userId) =>
    (await userRepository.findById(ctx.tenantId, userId)) ??
    (await userRepository.findDeactivated(ctx.tenantId, eq(users.id, userId))) ??
    (() => {
      throw notFound("User");
    })(),

  /* A deactivated account becomes active again: it can sign in with its old password (or an
     invitation) and is listed in the login directory again. Its profile and history were kept. */
  restore: async (ctx, userId) => {
    const user = await userRepository.restore(ctx.tenantId, userId);
    if (!user) {
      if (await userRepository.findById(ctx.tenantId, userId)) throw unprocessable("This account is not deactivated");
      throw notFound("User");
    }
    /* The per-request account check must not answer from a cached "inactive" */
    await forgetAccountState(ctx.tenantId, userId);
    await accountDirectory.added(ctx.tenantId, user);
    return user;
  },

  /* A changed sign-in email ends the account's sessions and tells the old address (auth
     module), and moves the account in the login directory */
  update: async (ctx, userId, data, options) => {
    await assertEmailNotDeactivated(ctx, data.email);
    const before = data.email ? await userRepository.findById(ctx.tenantId, userId) : null;
    const user = await base.update(ctx, userId, data, options);
    if (before && before.email !== user.email) {
      await accountDirectory.emailChanged(ctx.tenantId, userId, { oldEmail: before.email, newEmail: user.email });
      await publish(USER_EMAIL_CHANGED, {
        tenantId: ctx.tenantId,
        userId,
        oldEmail: before.email,
        newEmail: user.email
      });
    }
    return user;
  },

  deactivate: async (ctx, userId) => {
    if (userId === ctx.userId) throw unprocessable("You cannot deactivate your own account");

    const user = await userRepository.update(ctx.tenantId, userId, { isActive: false, status: "INACTIVE" });
    if (!user) throw notFound("User");
    /* Signed-in devices stop working now, not when their tokens expire */
    await revokeUserTokens(userId);
    await forgetAccountState(ctx.tenantId, userId);
    await accountDirectory.deactivated(ctx.tenantId, userId);
    return user;
  },

  /* For other modules: active accounts by id (contact details for messaging; { dbc } inside a transaction) */
  findManyByIds: (ctx, userIds, { dbc } = {}) =>
    userIds.length ? userRepository.findMany(ctx.tenantId, { conditions: [inArray(users.id, userIds)], dbc }) : [],

  /* For other modules: accounts by id, deactivated ones included (people who have left, by name) */
  findAnyByIds: (ctx, userIds) => (userIds.length ? userRepository.findAnyByIds(ctx.tenantId, userIds) : []),

  /* For the framework's per-request check (common/auth/accountState.js): the account's role
     and status as stored, or null (no such active account) */
  liveState: async (ctx, userId) => {
    const user = await userRepository.findCredentialsById(ctx.tenantId, userId);
    return user && { role: user.role, status: user.status, isActive: user.isActive };
  },

  /* For the audit trail: who is acting, as { name, role } now (or null) */
  actorOf: async (ctx, userId) => {
    const user = await userRepository.findById(ctx.tenantId, userId);
    return user && { name: `${user.firstName} ${user.lastName}`.trim(), role: user.role };
  },

  /* Active accounts with any of these roles */
  findByRoles: (ctx, roles) => userRepository.findMany(ctx.tenantId, { conditions: [inArray(users.role, roles)] }),

  /* For other modules: an active account by email (case-insensitive), or null */
  findByEmail: (ctx, email) =>
    userRepository.findOne(ctx.tenantId, [eq(users.email, String(email).trim().toLowerCase())]),

  /* For the auth module (sign-in, passwords) */
  credentials: {
    /* No school context: the active schools with an account for this email -> [{ id, code, name }] */
    schoolsFor: (email, options) => accountDirectory.schoolsFor(email, options),
    signedIn: (ctx, user) => accountDirectory.signedIn(ctx.tenantId, user),
    find: (ctx, email) => userRepository.findCredentials(ctx.tenantId, String(email).trim().toLowerCase()),
    findById: (ctx, userId) => userRepository.findCredentialsById(ctx.tenantId, userId),
    recordLogin: (ctx, userId, extra) => userRepository.recordLogin(ctx.tenantId, userId, extra),
    setPasswordHash: (ctx, userId, passwordHash, options) =>
      userRepository.setPasswordHash(ctx.tenantId, userId, passwordHash, options)
  },

  /* For other users/* submodules: create the account behind a new person (and list it in
     the login directory). Pass { dbc: tx } to join the caller's transaction. */
  createAccount: async (ctx, person, role, options) => {
    await assertEmailNotDeactivated(ctx, person.email);
    const account = await userRepository.create(ctx.tenantId, { ...person, role }, options);
    await accountDirectory.added(ctx.tenantId, account);
    return account;
  }
};
