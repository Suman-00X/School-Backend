import { sql } from "drizzle-orm";
import { check, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { activeRows, baseColumns } from "../../../../common/database/columns.js";
import { money } from "../../shared/models/money.columns.js";

/* A transport fee band ("Up to 5 km", "Zone B"): stops on it charge its monthly fee instead of
   their own, so one change re-prices every stop in the band (AUD-032) */
export const transportFeeSlabs = pgTable(
  "transport_fee_slabs",
  {
    ...baseColumns(),
    name: text("name").notNull(),
    monthlyFee: money("monthly_fee").notNull(),
    description: text("description")
  },
  t => [
    uniqueIndex("transport_fee_slabs_tenant_name_uq")
      .on(t.tenantId, sql`lower(${t.name})`)
      .where(activeRows(t)),
    check("transport_fee_slabs_fee_chk", sql`${t.monthlyFee} >= 0`)
  ]
);
