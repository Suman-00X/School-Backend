import { and, asc, eq, getTableColumns, isNull, lt, or, sql } from "drizzle-orm";
import { platformDb } from "../../../../common/tenancy/context.js";
import { systemAdmins } from "../models/systemAdmin.registry.js";

/* System admins live in the platform database (no school context). Reads leave the
   password hash, the authenticator secrets and the recovery code digests out, except the
   reads sign-in needs. */
const {
  passwordHash: _password,
  totpSecret: _totp,
  totpPendingSecret: _pending,
  recoveryCodes: _codes,
  ...visibleColumns
} = getTableColumns(systemAdmins);

/* How many recovery codes are left, without reading them */
const withCodesLeft = {
  ...visibleColumns,
  recoveryCodesLeft: sql`jsonb_array_length(${systemAdmins.recoveryCodes})`.mapWith(Number)
};

export const systemAdminRepository = {
  findById: async id => {
    const [row] = await platformDb().select(withCodesLeft).from(systemAdmins).where(eq(systemAdmins.id, id)).limit(1);
    return row ?? null;
  },

  findCredentials: async email => {
    const [row] = await platformDb().select().from(systemAdmins).where(eq(systemAdmins.email, email)).limit(1);
    return row ?? null;
  },

  /* Everything, for the second factor */
  findSecrets: async id => {
    const [row] = await platformDb().select().from(systemAdmins).where(eq(systemAdmins.id, id)).limit(1);
    return row ?? null;
  },

  list: () => platformDb().select(withCodesLeft).from(systemAdmins).orderBy(asc(systemAdmins.name)),

  create: async values => {
    const [row] = await platformDb().insert(systemAdmins).values(values).returning(visibleColumns);
    return row;
  },

  update: (id, changes) => platformDb().update(systemAdmins).set(changes).where(eq(systemAdmins.id, id)),

  /* Accept an authenticator code's step once: false when that step (or a later one) was
     already used, also when two requests race with the same code */
  claimTotpStep: async (id, step) => {
    const rows = await platformDb()
      .update(systemAdmins)
      .set({ totpLastStep: step })
      .where(and(eq(systemAdmins.id, id), or(isNull(systemAdmins.totpLastStep), lt(systemAdmins.totpLastStep, step))))
      .returning({ id: systemAdmins.id });
    return rows.length === 1;
  },

  /* Use up one recovery code (by digest) -> the number left, or null when it is not (or no
     longer) there */
  consumeRecoveryCode: async (id, codeDigest) => {
    const [row] = await platformDb()
      .update(systemAdmins)
      .set({ recoveryCodes: sql`${systemAdmins.recoveryCodes} - ${codeDigest}::text` })
      .where(and(eq(systemAdmins.id, id), sql`${systemAdmins.recoveryCodes} ? ${codeDigest}::text`))
      .returning({ left: sql`jsonb_array_length(${systemAdmins.recoveryCodes})`.mapWith(Number) });
    return row ? row.left : null;
  }
};
