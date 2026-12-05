import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { lowerOf } from "../../../../common/database/sorting.js";
import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import { forgetAccountState } from "../../../../common/auth/accountState.js";
import { publish } from "../../../../common/events/events.js";
import { AppError, ERROR_CODES, conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { indianMobile } from "../../../../common/messaging/phone.js";
import { FAMILY_ROLES } from "../../shared/constants/user.constants.js";
import { users } from "../models/user.schema.js";
import { userRepository } from "../repositories/user.repository.js";
import { accountMatches } from "../../shared/utils/search.util.js";
import { accountDirectory } from "./accountDirectory.service.js";

export const USER_EMAIL_CHANGED = "users.account.emailChanged";

/* A phone number compared by its last 10 digits ("+91 98765 43210" = "098765-43210"); null
   when it has fewer */
export const phoneKey = phone => {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
};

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

/* One parent account per mobile number in a school (AUD-013): siblings share their parent's
   account, so a second parent record with the same number is almost always a duplicate. 409
   naming the parent, so the caller can link that parent instead. (Checked here, not by an
   index: schools may hold such duplicates from before.) */
const assertParentPhoneFree = async (ctx, role, phone, exceptUserId) => {
  const e164 = role === "PARENT" ? indianMobile(phone) : null;
  if (!e164) return;
  const held = await userRepository.findOne(ctx.tenantId, [
    eq(users.phoneE164, e164),
    eq(users.role, "PARENT"),
    ...(exceptUserId ? [ne(users.id, exceptUserId)] : [])
  ]);
  if (!held) return;
  throw new AppError(
    409,
    ERROR_CODES.CONFLICT,
    `${phone} is already the mobile number of ${held.firstName} ${held.lastName} (parent). Link that parent instead of adding another one.`,
    [
      {
        field: "phone",
        message: "belongs to another parent (link them instead)",
        reason: "PARENT_PHONE_TAKEN",
        userId: held.id
      }
    ]
  );
};

/* A username is unique in the school */
const assertUsernameFree = async (ctx, username, exceptUserId) => {
  if (!username) return;
  const held = await userRepository.findOne(ctx.tenantId, [
    eq(users.username, username),
    ...(exceptUserId ? [ne(users.id, exceptUserId)] : [])
  ]);
  const deactivated =
    !held &&
    (await userRepository.findDeactivated(
      ctx.tenantId,
      and(eq(users.username, username), exceptUserId ? ne(users.id, exceptUserId) : undefined)
    ));
  if (held || deactivated) throw conflict(`The username ${username} is already taken in this school`);
};

const SIGN_IN_FIELDS = ["email", "username", "phone"];

/* hasPassword: the account can sign in with a password. Accounts seeded or imported with one
   have no passwordChangedAt (that records invitations and resets), so the flag reads the stored
   hash instead (never returned itself) */
const withPasswordFlag = async (ctx, rows) => {
  const has = await userRepository.idsWithPassword(
    ctx.tenantId,
    rows.map(r => r.id)
  );
  return rows.map(r => ({ ...r, hasPassword: has.has(r.id) }));
};

const listAccounts = (ctx, { page, limit, sort, search, role, status }) =>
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
      );

export const accountService = {
  /* status=INACTIVE: the deactivated accounts (to restore one); otherwise active accounts */
  list: async (ctx, query) => {
    const page = await listAccounts(ctx, query);
    return { ...page, rows: await withPasswordFlag(ctx, page.rows) };
  },

  /* An active account, or a deactivated one (isActive false) */
  getById: async (ctx, userId) => {
    const user =
      (await userRepository.findById(ctx.tenantId, userId)) ??
      (await userRepository.findDeactivated(ctx.tenantId, eq(users.id, userId)));
    if (!user) throw notFound("User");
    const [flagged] = await withPasswordFlag(ctx, [user]);
    return flagged;
  },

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
  /* Email, username and phone are sign-in identifiers (AUD-013): a change moves the account in
     the login directory; only students and parents may have no email */
  update: async (ctx, userId, data, options) => {
    await assertEmailNotDeactivated(ctx, data.email);
    const touchesSignIn = SIGN_IN_FIELDS.some(field => data[field] !== undefined);
    const before = touchesSignIn ? await userRepository.findById(ctx.tenantId, userId) : null;
    if (before) {
      if (data.email === null && before.email && !FAMILY_ROLES.includes(before.role)) {
        throw unprocessable("Staff and teachers sign in with their email: it cannot be removed");
      }
      if (data.phone !== undefined) await assertParentPhoneFree(ctx, before.role, data.phone, userId);
      if (data.username) await assertUsernameFree(ctx, data.username, userId);
    }
    const user = await base.update(ctx, userId, data, options);
    if (before && SIGN_IN_FIELDS.some(field => (before[field] ?? null) !== (user[field] ?? null))) {
      await accountDirectory.changed(ctx.tenantId, user);
    }
    if (before && (before.email ?? null) !== (user.email ?? null)) {
      await publish(USER_EMAIL_CHANGED, {
        tenantId: ctx.tenantId,
        userId,
        oldEmail: before.email,
        newEmail: user.email
      });
    }
    return user;
  },

  /* For the auth module: give an account a username (first sign-in slips) */
  setUsername: async (ctx, userId, username) => {
    await assertUsernameFree(ctx, username, userId);
    const user = await userRepository.update(ctx.tenantId, userId, { username });
    if (user) await accountDirectory.changed(ctx.tenantId, user);
    return user;
  },

  /* Is this username free in the school (deactivated accounts included)? */
  usernameFree: async (ctx, username) => {
    try {
      await assertUsernameFree(ctx, username);
      return true;
    } catch {
      return false;
    }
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

  /* For other modules: the active account of this role with this Indian mobile number (any
     way it is written), or null */
  findByMobile: async (ctx, phone, role) => {
    const e164 = indianMobile(phone);
    if (!e164) return null;
    return userRepository.findOne(ctx.tenantId, [eq(users.phoneE164, e164), eq(users.role, role)]);
  },

  /* For other modules: an active account by email (case-insensitive), or null */
  findByEmail: (ctx, email) =>
    userRepository.findOne(ctx.tenantId, [eq(users.email, String(email).trim().toLowerCase())]),

  /* For imports: active accounts holding any of these emails (lower-case) */
  findByEmails: (ctx, emails) =>
    emails.length
      ? userRepository.findMany(ctx.tenantId, {
          conditions: [inArray(users.email, [...new Set(emails.map(e => String(e).trim().toLowerCase()))])]
        })
      : [],

  /* For imports: active accounts of a role whose phone ends with the same 10 digits as one of
     these numbers (spaces, dashes and a +91 prefix do not matter) */
  findByPhones: (ctx, phones, role) => {
    const keys = [...new Set(phones.map(phoneKey).filter(Boolean))];
    if (!keys.length) return [];
    return userRepository.findMany(ctx.tenantId, {
      conditions: [
        eq(users.role, role),
        inArray(sql`right(regexp_replace(coalesce(${users.phone}, ''), '[^0-9]', '', 'g'), 10)`, keys)
      ]
    });
  },

  /* For the auth module (sign-in, passwords) */
  credentials: {
    /* No school context: the active schools with an account for this email, or { email } /
       { username } -> [{ id, code, name, status }]; { includeSuspended } adds suspended ones */
    schoolsFor: (identifier, options) => accountDirectory.schoolsFor(identifier, options),
    /* No school context: accounts using this mobile number -> [{ tenantId, code, name, userId }] */
    accountsForPhone: e164 => accountDirectory.accountsForPhone(e164),
    signedIn: (ctx, user) => accountDirectory.signedIn(ctx.tenantId, user),
    /* By email (a string), or { email } / { username } */
    find: (ctx, identifier) => {
      const { email, username } = typeof identifier === "string" ? { email: identifier } : identifier;
      return userRepository.findCredentials(
        ctx.tenantId,
        email ? { email: String(email).trim().toLowerCase() } : { username: String(username).trim().toLowerCase() }
      );
    },
    /* Family accounts of this school using the number, among userIds (from the directory) */
    findByPhone: (ctx, e164, userIds) => userRepository.findByPhone(ctx.tenantId, e164, userIds),
    findById: (ctx, userId) => userRepository.findCredentialsById(ctx.tenantId, userId),
    recordLogin: (ctx, userId, extra) => userRepository.recordLogin(ctx.tenantId, userId, extra),
    setPasswordHash: (ctx, userId, passwordHash, options) =>
      userRepository.setPasswordHash(ctx.tenantId, userId, passwordHash, options)
  },

  /* For other users/* submodules: create the account behind a new person (and list it in
     the login directory). Pass { dbc: tx } to join the caller's transaction. */
  createAccount: async (ctx, person, role, options) => {
    await assertEmailNotDeactivated(ctx, person.email);
    await assertParentPhoneFree(ctx, role, person.phone);
    await assertUsernameFree(ctx, person.username);
    const account = await userRepository.create(ctx.tenantId, { ...person, role }, options);
    await accountDirectory.added(ctx.tenantId, account);
    return account;
  }
};
