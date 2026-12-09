import { sql } from "drizzle-orm";
import { db } from "./postgres.js";

/* Small SQL helpers repositories share (AUD-150) */

/* The rows of a raw query on the current school's database (or on `dbc`, e.g. a transaction) */
export const queryRows = async (query, dbc = db) => (await dbc.execute(query)).rows;

/* In an upsert's "ON CONFLICT DO UPDATE SET": the value the insert proposed for a column */
export const excluded = column => sql.raw(`excluded."${column.name}"`);

/* Text matched literally by LIKE / ILIKE (with the default "\" escape): "50%_off" -> "50\%\_off" */
export const escapeLike = text => text.replace(/[\\%_]/g, char => `\\${char}`);

/* A timestamp column within school days [from, to] (YYYY-MM-DD) in a time zone, compared as
   the moments those days begin and end there (AUD-086): the column stays bare, so an index on
   it can be used and no row is converted. Same rows as
   "(column AT TIME ZONE tz)::date BETWEEN from AND to". `from` and `to` may be SQL too
   (y.start_date). */
export const onLocalDays = (column, from, to, timeZone) =>
  sql`${column} >= (${from}::date::timestamp AT TIME ZONE ${timeZone}) AND ${column} < ((${to}::date + 1)::timestamp AT TIME ZONE ${timeZone})`;

/* The same for [monthStart, monthStart + 1 month) */
export const inLocalMonth = (column, monthStart, timeZone) =>
  sql`${column} >= (${monthStart}::date::timestamp AT TIME ZONE ${timeZone}) AND ${column} < ((${monthStart}::date + interval '1 month') AT TIME ZONE ${timeZone})`;
