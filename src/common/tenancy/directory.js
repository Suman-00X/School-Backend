import { and, eq, lt, sql } from "drizzle-orm";
import { keyedDigest } from "../crypto/integrity.js";
import { platformDb } from "./context.js";
import {
  platformAccountDirectory as directory,
  platformPhoneDirectory as phones,
  platformTenants
} from "./registry.schema.js";

/* The login directory (platform database): which schools have an account for a sign-in
   email or school-issued username, so a person signs in with it and a password alone; and
   (phone directory) which accounts use a mobile number, for sign-in with a one-time code.

   - Only HMAC-SHA256(key, normalised email) is stored. The key is derived from the master
     key (DATA_ENCRYPTION_KEY, see crypto/keys.js); after changing that key, rebuild.
   - It is a copy of the schools' own users tables, written outside their transactions:
     a row may outlive an account whose creation rolled back (harmless: sign-in finds no
     account there), and replaceSchool() makes one school's rows exact again. */

const PURPOSE = "login-directory-email";
const BATCH = 1000;

export const normaliseEmail = email =>
  String(email ?? "")
    .trim()
    .toLowerCase();
export const emailDigest = email => keyedDigest(PURPOSE, normaliseEmail(email));
/* A username never holds "@", so it cannot collide with an email; the prefix keeps the two
   apart anyway. Same table, same column. */
export const usernameDigest = username => keyedDigest(PURPOSE, `username:${normaliseEmail(username)}`);
/* A mobile number in E.164 (common/messaging/phone.js) */
export const phoneDigest = e164 => keyedDigest("login-directory-phone", String(e164));

/* A sign-in identifier: { email } or { username } -> its digest */
export const identifierDigest = ({ email, username }) => (email ? emailDigest(email) : usernameDigest(username));

const rowFor = (tenantId, userId, email) => ({ emailDigest: emailDigest(email), tenantId, userId });
const rowsFor = (tenantId, { userId, email, username }) => [
  ...(email ? [{ emailDigest: emailDigest(email), tenantId, userId }] : []),
  ...(username ? [{ emailDigest: usernameDigest(username), tenantId, userId }] : [])
];

export const loginDirectory = {
  /* This school has an account with this email (insert or re-point; safe to repeat) */
  record: (tenantId, userId, email) =>
    platformDb()
      .insert(directory)
      .values(rowFor(tenantId, userId, email))
      .onConflictDoUpdate({
        target: [directory.emailDigest, directory.tenantId],
        set: { userId, updatedAt: sql`now()` }
      }),

  /* Only when missing (sign-in with a school code heals a row lost to a failed write) */
  ensure: (tenantId, userId, email) =>
    platformDb()
      .insert(directory)
      .values(rowFor(tenantId, userId, email))
      .onConflictDoNothing(),

  /* The account no longer signs in with this email (changed), or at all (no email given) */
  forget: (tenantId, userId, email) =>
    platformDb()
      .delete(directory)
      .where(
        and(
          eq(directory.tenantId, tenantId),
          eq(directory.userId, userId),
          email === undefined ? undefined : eq(directory.emailDigest, emailDigest(email))
        )
      ),

  /* Make one account's rows exactly its current identifiers (email, username, phone):
     after a create, a change of any of them, or a restore. Safe to repeat. */
  syncAccount: (tenantId, { userId, email, username, phoneE164 }) =>
    platformDb().transaction(async tx => {
      await tx.delete(directory).where(and(eq(directory.tenantId, tenantId), eq(directory.userId, userId)));
      await tx.delete(phones).where(and(eq(phones.tenantId, tenantId), eq(phones.userId, userId)));
      const rows = rowsFor(tenantId, { userId, email, username });
      if (rows.length)
        await tx
          .insert(directory)
          .values(rows)
          .onConflictDoUpdate({
            target: [directory.emailDigest, directory.tenantId],
            set: { userId, updatedAt: sql`now()` }
          });
      if (phoneE164)
        await tx
          .insert(phones)
          .values({ phoneDigest: phoneDigest(phoneE164), tenantId, userId })
          .onConflictDoNothing();
    }),

  /* The account no longer signs in at all (deactivated): every row, both directories */
  forgetAccount: (tenantId, userId) =>
    platformDb().transaction(async tx => {
      await tx.delete(directory).where(and(eq(directory.tenantId, tenantId), eq(directory.userId, userId)));
      await tx.delete(phones).where(and(eq(phones.tenantId, tenantId), eq(phones.userId, userId)));
    }),

  /* Active schools with an account for this email, or { email } / { username }
     -> [{ id, code, name, status }], by name. includeSuspended: suspended schools too
     (sign-in tells a right password that the school is suspended); limit: null for all */
  schoolsFor: (identifier, { limit, includeSuspended = false }) => {
    const query = platformDb()
      .select({
        id: platformTenants.id,
        code: platformTenants.code,
        name: platformTenants.name,
        status: platformTenants.status
      })
      .from(directory)
      .innerJoin(platformTenants, eq(platformTenants.id, directory.tenantId))
      .where(
        and(
          eq(
            directory.emailDigest,
            typeof identifier === "string" ? emailDigest(identifier) : identifierDigest(identifier)
          ),
          includeSuspended ? undefined : eq(platformTenants.status, "ACTIVE")
        )
      )
      .orderBy(platformTenants.name, platformTenants.code);
    return limit ? query.limit(limit) : query;
  },

  /* Accounts in active schools that use this mobile number -> [{ tenantId, code, name, userId }] */
  accountsForPhone: (e164, { limit }) =>
    platformDb()
      .select({
        tenantId: platformTenants.id,
        code: platformTenants.code,
        name: platformTenants.name,
        userId: phones.userId
      })
      .from(phones)
      .innerJoin(platformTenants, eq(platformTenants.id, phones.tenantId))
      .where(and(eq(phones.phoneDigest, phoneDigest(e164)), eq(platformTenants.status, "ACTIVE")))
      .orderBy(platformTenants.name, platformTenants.code)
      .limit(limit),

  /* Make one school's rows exactly `accounts` ([{ userId, email, username, phoneE164 }]);
     idempotent. Phone rows: only the accounts with phoneE164 (families).
     now() is the transaction's start time: every row written here carries it, and rows
     written by other connections after this started are kept. */
  replaceSchool: (tenantId, accounts) =>
    platformDb().transaction(async tx => {
      const rows = accounts.flatMap(account => rowsFor(tenantId, account));
      for (let i = 0; i < rows.length; i += BATCH) {
        await tx
          .insert(directory)
          .values(rows.slice(i, i + BATCH))
          .onConflictDoUpdate({
            target: [directory.emailDigest, directory.tenantId],
            set: { userId: sql`excluded.user_id`, updatedAt: sql`now()` }
          });
      }
      const removed = await tx
        .delete(directory)
        .where(and(eq(directory.tenantId, tenantId), lt(directory.updatedAt, sql`now()`)))
        .returning({ userId: directory.userId });
      const phoneRows = accounts
        .filter(account => account.phoneE164)
        .map(account => ({ phoneDigest: phoneDigest(account.phoneE164), tenantId, userId: account.userId }));
      for (let i = 0; i < phoneRows.length; i += BATCH) {
        await tx
          .insert(phones)
          .values(phoneRows.slice(i, i + BATCH))
          .onConflictDoUpdate({
            target: [phones.phoneDigest, phones.tenantId, phones.userId],
            set: { updatedAt: sql`now()` }
          });
      }
      const removedPhones = await tx
        .delete(phones)
        .where(and(eq(phones.tenantId, tenantId), lt(phones.updatedAt, sql`now()`)))
        .returning({ userId: phones.userId });
      return {
        accounts: accounts.length,
        identifiers: rows.length,
        phones: phoneRows.length,
        removed: removed.length + removedPhones.length
      };
    })
};
