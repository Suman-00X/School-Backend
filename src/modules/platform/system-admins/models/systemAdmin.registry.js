import { bigint, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/* In the PLATFORM database: the system admins, who own the platform, onboard schools
   (tenants) and charge them. Not a school account: a system admin signs in to the admin
   console only, with a session no school endpoint accepts. The first one is created with
   `npm run platform:admin`.

   Every system admin signs in with a password and an authenticator app (TOTP, RFC 6238;
   AUD-036): the secret is encrypted at rest (crypto/fieldEncryption.js), the recovery codes
   are kept as digests only. */
export const systemAdminStatus = pgEnum("platform_admin_status", ["ACTIVE", "DISABLED"]);

export const systemAdmins = pgTable(
  "platform_admins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /* Stored lower-case */
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    status: systemAdminStatus("status").notNull().default("ACTIVE"),
    /* Sessions started before this are over (signing out, a new password) */
    sessionsValidAfter: timestamp("sessions_valid_after", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /* The authenticator app's secret (enc:v1:…), once enrolment is confirmed with a code */
    totpSecret: text("totp_secret"),
    totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
    /* A secret offered at sign-in and not confirmed yet (enrolment) */
    totpPendingSecret: text("totp_pending_secret"),
    /* The 30-second step of the last accepted code: that code and older ones are refused */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    /* SHA-256 digests of the unused recovery codes (each works once) */
    recoveryCodes: jsonb("recovery_codes").$type().notNull().default([]),
    recoveryCodesGeneratedAt: timestamp("recovery_codes_generated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date())
  },
  t => [uniqueIndex("platform_admins_email_uq").on(t.email)]
);
