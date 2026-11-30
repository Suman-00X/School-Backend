import { sql } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { LIFECYCLE_SETTING } from "../constants/privacy.constants.js";

/* A transaction in which the data-lifecycle code (erasure, retention purges) may change rows of
   archived academic years: the archive guard (assert_academic_year_writable) lets this
   transaction through, and only this one (SET LOCAL). Nothing else sets it. */
export const lifecycleTransaction = fn =>
  transaction(async tx => {
    await tx.execute(sql`select set_config(${LIFECYCLE_SETTING}, 'on', true)`);
    return fn(tx);
  });

/* Rows changed by a raw statement */
export const affected = result => Number(result?.rowCount ?? result?.length ?? 0);
