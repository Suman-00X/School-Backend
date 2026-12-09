import { logger } from "../../../../common/logging/logger.js";
import { listTenantRecords, runInTenant } from "../../../../common/tenancy/context.js";
import { loginDirectory } from "../../../../common/tenancy/directory.js";
import { FAMILY_ROLES } from "../../shared/constants/user.constants.js";
import { userRepository } from "../repositories/user.repository.js";

/* Keeps the platform login directory (which schools have an account for an email or
   username, and which accounts use a mobile number) in step with this school's accounts.
   The account service calls it on every create, change of email, username or phone, and
   deactivation; rebuild() recomputes a school from its users table.

   Which accounts are listed: every account that has not been deactivated, whatever its
   status, so a BLOCKED account still gets "This account is disabled" at sign-in.
   Deactivated (removed) accounts cannot sign in at all and are dropped. Only family accounts
   (students, parents) are listed by mobile number: staff sign in with email and password. */

const MAX_SCHOOLS = 20;
/* A number shared by a family across schools stays well under this */
const MAX_PHONE_ACCOUNTS = 20;

/* What the directory holds for an account */
export const directoryEntry = account => ({
  userId: account.id ?? account.userId,
  email: account.email ?? null,
  username: account.username ?? null,
  phoneE164: FAMILY_ROLES.includes(account.role) ? (account.phoneE164 ?? null) : null
});

/* Writes after the school's change has committed: a failure is logged, not raised (the
   change itself stands), and the next rebuild or sign-in with a school code repairs it */
const bestEffort = async (what, context, write) => {
  try {
    await write();
  } catch (error) {
    logger.error({ err: error, ...context }, `Login directory not updated (${what}); run npm run directory:rebuild`);
  }
};

export const accountDirectory = {
  /* A new account. Called inside the creating transaction, before it commits: a failure
     aborts the creation, and a rolled-back creation leaves a harmless row behind. */
  added: (tenantId, account) => loginDirectory.syncAccount(tenantId, directoryEntry(account)),

  /* The email, username or phone of an account changed (or it was restored) */
  changed: (tenantId, account) =>
    bestEffort("sign-in identifiers changed", { tenantId, userId: account.id }, () =>
      loginDirectory.syncAccount(tenantId, directoryEntry(account))
    ),

  deactivated: (tenantId, userId) =>
    bestEffort("account deactivated", { tenantId, userId }, () => loginDirectory.forgetAccount(tenantId, userId)),

  /* Sign-in with a school code proved this account: make sure it is listed */
  signedIn: (tenantId, user) =>
    bestEffort("sign-in", { tenantId, userId: user.id }, () =>
      user.email
        ? loginDirectory.ensure(tenantId, user.id, user.email)
        : loginDirectory.syncAccount(tenantId, directoryEntry(user))
    ),

  /* For sign-in: active schools with an account for this email, or { email } / { username }
     (at most 20 unless options.limit says otherwise; null: every one, for reset links, which
     cost no password check, AUD-131); { includeSuspended } adds suspended schools */
  schoolsFor: (identifier, options = {}) => loginDirectory.schoolsFor(identifier, { limit: MAX_SCHOOLS, ...options }),

  /* For sign-in by mobile number: [{ tenantId, code, name, userId }] in active schools */
  accountsForPhone: e164 => loginDirectory.accountsForPhone(e164, { limit: MAX_PHONE_ACCOUNTS }),

  /* Recompute one school's rows from its users table -> { accounts, removed, … } */
  rebuild: async tenantId => {
    const accounts = await runInTenant(tenantId, () => userRepository.listSignInIdentifiers(tenantId));
    return loginDirectory.replaceSchool(tenantId, accounts.map(directoryEntry));
  },

  /* Every active school, one after another; a failing school is reported and skipped.
     Suspended schools keep their rows (sign-in skips them until they are active again). */
  rebuildAll: async () => {
    const results = [];
    for (const record of await listTenantRecords({ status: "ACTIVE" })) {
      try {
        results.push({ code: record.code, ok: true, ...(await accountDirectory.rebuild(record.id)) });
      } catch (error) {
        logger.error({ err: error, tenant: record.code }, "Login directory rebuild failed");
        results.push({ code: record.code, ok: false, error: error.message });
      }
    }
    return results;
  }
};
