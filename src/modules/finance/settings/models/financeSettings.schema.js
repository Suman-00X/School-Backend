import { sql } from "drizzle-orm";
import { check, integer, pgEnum, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/user.schema.js";
import { PRORATA_RULES } from "../../shared/constants/finance.constants.js";
import { money } from "../../shared/models/money.columns.js";

export const prorataRule = pgEnum("prorata_rule", PRORATA_RULES);

/* A school's finance settings (one row, created on first change) */
export const financeSettings = pgTable(
  "finance_settings",
  {
    ...baseColumns(),
    /* Refunds by accountants up to this amount (per payment, or per student's credit) need
       no administrator's approval. 0: every accountant's refund needs one. Administrators
       need no approval. */
    refundApprovalLimit: money("refund_approval_limit").notNull().default(0),
    /* A counter payment may be dated up to this many days before today (never in the future,
       never before its invoice was issued); older only by an administrator, with a reason */
    paymentBackdateDays: integer("payment_backdate_days").notNull().default(7),
    /* Transport and hostel billing: how a month used only in part is charged (AUD-032) */
    prorataRule: prorataRule("prorata_rule").notNull().default("FULL_MONTH"),
    updatedBy: uuid("updated_by").references(() => users.id)
  },
  t => [
    uniqueIndex("finance_settings_tenant_uq").on(t.tenantId).where(activeRows(t)),
    check("finance_settings_refund_limit_chk", sql`${t.refundApprovalLimit} >= 0`),
    check("finance_settings_backdate_chk", sql`${t.paymentBackdateDays} BETWEEN 0 AND 365`)
  ]
);
