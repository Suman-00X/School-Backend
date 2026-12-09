import { sql } from "drizzle-orm";
import { check, date, index, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { searchName, trigramIndex } from "../../../../common/database/search.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";
import { GENDERS, USER_STATUSES } from "../../shared/constants/user.constants.js";

export const userRole = pgEnum("user_role", ALL_ROLES);
export const userStatus = pgEnum("user_status", USER_STATUSES);
export const gender = pgEnum("gender", GENDERS);

/* "98765 43210", "+91-98765-43210", "09876543210", "919876543210" -> "+919876543210" */
const PHONE_DIGITS = sql.raw(`regexp_replace(phone, '[[:space:]().-]', '', 'g')`);
const PHONE_E164 = sql`CASE
  WHEN ${PHONE_DIGITS} ~ '^[+]91[6-9][0-9]{9}$' THEN ${PHONE_DIGITS}
  WHEN ${PHONE_DIGITS} ~ '^91[6-9][0-9]{9}$' THEN '+' || ${PHONE_DIGITS}
  WHEN ${PHONE_DIGITS} ~ '^0?[6-9][0-9]{9}$' THEN '+91' || right(${PHONE_DIGITS}, 10)
END`;

/* Login identity + personal details, one per person (any role) */
export const users = pgTable(
  "users",
  {
    ...baseColumns(),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    lastName: text("last_name").notNull(),
    /* Optional for students and parents (AUD-013): a family may sign in with a mobile number
       or a school-issued username instead; staff keep an email (users_staff_email_chk) */
    email: text("email"),
    phone: text("phone"),
    /* The phone as an Indian mobile number in E.164 (+91XXXXXXXXXX), or null: what sign-in by
       mobile number, SMS and WhatsApp use. Computed by the database from phone; the same rule
       as common/messaging/phone.js indianMobile() */
    phoneE164: text("phone_e164").generatedAlwaysAs(PHONE_E164),
    /* A school-issued sign-in name for people without email (first sign-in slips), unique in
       the school: lower case letters, digits, dot, dash, underscore */
    username: text("username"),
    passwordHash: text("password_hash"),
    role: userRole("role").notNull(),
    gender: gender("gender"),
    dob: date("dob"),
    address: text("address"),
    status: userStatus("status").notNull().default("ACTIVE"),
    /* Sign-in state (see modules/auth; attempt limits live in the cache) */
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /* The person was erased (privacy): the row keeps only a placeholder name */
    erasedAt: timestamp("erased_at", { withTimezone: true })
  },
  t => [
    uniqueIndex("users_tenant_email_uq").on(t.tenantId, t.email),
    uniqueIndex("users_tenant_username_uq").on(t.tenantId, t.username),
    index("users_tenant_phone_e164_idx").on(t.tenantId, t.phoneE164),
    index("users_tenant_role_idx").on(t.tenantId, t.role),
    check("users_staff_email_chk", sql`${t.email} IS NOT NULL OR ${t.role} IN ('STUDENT', 'PARENT')`),
    /* ?search= by part of the name, email or phone (AUD-086, common/database/search.js) */
    trigramIndex("users_full_name_trgm_idx", searchName(t.firstName, t.middleName, t.lastName)),
    trigramIndex("users_short_name_trgm_idx", searchName(t.firstName, t.lastName)),
    trigramIndex("users_email_trgm_idx", t.email),
    trigramIndex("users_phone_trgm_idx", t.phone)
  ]
);
