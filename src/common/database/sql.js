import { sql } from "drizzle-orm";
import { db } from "./postgres.js";

/* Small SQL helpers repositories share (AUD-150) */

/* The rows of a raw query on the current school's database (or on `dbc`, e.g. a transaction) */
export const queryRows = async (query, dbc = db) => (await dbc.execute(query)).rows;

/* In an upsert's "ON CONFLICT DO UPDATE SET": the value the insert proposed for a column */
export const excluded = column => sql.raw(`excluded."${column.name}"`);

/* Text matched literally by LIKE / ILIKE (with the default "\" escape): "50%_off" -> "50\%\_off" */
export const escapeLike = text => text.replace(/[\\%_]/g, char => `\\${char}`);
