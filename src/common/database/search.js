import { sql } from "drizzle-orm";
import { index } from "drizzle-orm/pg-core";

/* Substring search ("…ILIKE '%asha%'") that an index can serve (AUD-086, migration 0084): a GIN
   index with pg_trgm's gin_trgm_ops on the searched column or expression. A name or a list is
   searched through an IMMUTABLE SQL function (concat_ws and array_to_string are only STABLE, so
   an index can't hold them): the query must use the same expression as the index. The
   functions are created by migration 0084, the indexes only where pg_trgm could be created. */

export const trigramIndex = (name, expression) => index(name).using("gin", sql`${expression} gin_trgm_ops`);

/* "first middle last" or "first last" (null parts left out), as concat_ws(' ', …) */
export const searchName = (...parts) => sql`school_search_name(${sql.join(parts, sql`, `)})`;

/* A text[] as one string, as array_to_string(list, ' ') */
export const searchList = column => sql`school_search_list(${column})`;
