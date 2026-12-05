import { integer, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { ADMISSION_NUMBER_SERIES, ROLL_NUMBER_ORDERS } from "../../shared/constants/academic.constants.js";

export const rollNumberOrder = pgEnum("roll_number_order", ROLL_NUMBER_ORDERS);
export const admissionNumberSeries = pgEnum("admission_number_series", ADMISSION_NUMBER_SERIES);

/* One per school (created with defaults on first read). How roll numbers are ordered when
   they are assigned: by name, or by the previous year's published final result. And the
   admission age rule (AUD-059): a class takes students of its usual age (Class 1: 6 at the
   start of the year) give or take ageToleranceYears; null: no age rule.
   Admission numbers (AUD-031): YEARLY = ADM<yy>-<serial> per admitting year (D-74); CONTINUOUS =
   prefix + serial padded to width, one series for every year, so a school that imported its
   old numbers carries on after the highest one. */
export const enrollmentPolicies = pgTable(
  "enrollment_policies",
  {
    ...baseColumns(),
    rollNumberOrder: rollNumberOrder("roll_number_order").notNull().default("ALPHABETICAL"),
    ageToleranceYears: integer("age_tolerance_years").default(2),
    admissionNumberSeries: admissionNumberSeries("admission_number_series").notNull().default("YEARLY"),
    admissionNumberPrefix: text("admission_number_prefix").notNull().default(""),
    admissionNumberWidth: integer("admission_number_width").notNull().default(4)
  },
  t => [uniqueIndex("enrollment_policies_tenant_uq").on(t.tenantId)]
);
