import { integer, pgEnum, pgTable, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { ROLL_NUMBER_ORDERS } from "../../shared/constants/academic.constants.js";

export const rollNumberOrder = pgEnum("roll_number_order", ROLL_NUMBER_ORDERS);

/* One per school (created with defaults on first read). How roll numbers are ordered when
   they are assigned: by name, or by the previous year's published final result. And the
   admission age rule (AUD-059): a class takes students of its usual age (Class 1: 6 at the
   start of the year) give or take ageToleranceYears; null: no age rule. */
export const enrollmentPolicies = pgTable(
  "enrollment_policies",
  {
    ...baseColumns(),
    rollNumberOrder: rollNumberOrder("roll_number_order").notNull().default("ALPHABETICAL"),
    ageToleranceYears: integer("age_tolerance_years").default(2)
  },
  t => [uniqueIndex("enrollment_policies_tenant_uq").on(t.tenantId)]
);
