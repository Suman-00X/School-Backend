import { sql } from "drizzle-orm";
import { databaseFailure } from "./connectionErrors.js";
import { conflict } from "../http/errors.js";

/* AUD-052: deleting a record created by mistake. What still points at a row through a foreign
   key, read from the catalogue so every module's tables are covered, new ones included:
   [{ table, column, count }] (every row counts, removed ones too, because the row is then
   deleted for good). `except`: tables whose rows go with the record (deleted by the caller). */
/* References held in uuid[] columns, which can't be foreign keys (triggers stand in: AUD-135,
   migration 0087) */
const ARRAY_REFERENCES = { classes: [{ table: "calendar_events", column: "class_ids" }] };

export const referencesTo = async (dbc, table, id, { except = [] } = {}) => {
  const { rows: keys } = await dbc.execute(sql`
    SELECT referencing.relname AS "table", attribute.attname AS "column"
    FROM pg_constraint fk
    JOIN pg_class referencing ON referencing.oid = fk.conrelid
    JOIN pg_attribute attribute ON attribute.attrelid = fk.conrelid AND attribute.attnum = fk.conkey[1]
    WHERE fk.contype = 'f' AND fk.confrelid = ${table}::regclass AND cardinality(fk.conkey) = 1
    ORDER BY 1, 2`);
  const found = [];
  for (const key of keys) {
    if (except.includes(key.table)) continue;
    const {
      rows: [{ count }]
    } = await dbc.execute(
      sql`SELECT count(*)::int AS count FROM ${sql.identifier(key.table)} WHERE ${sql.identifier(key.column)} = ${id}`
    );
    if (count) found.push({ ...key, count });
  }
  for (const key of ARRAY_REFERENCES[table] ?? []) {
    if (except.includes(key.table)) continue;
    const {
      rows: [{ count }]
    } = await dbc.execute(
      sql`SELECT count(*)::int AS count FROM ${sql.identifier(key.table)} WHERE ${sql.identifier(key.column)} @> ARRAY[${id}]::uuid[]`
    );
    if (count) found.push({ ...key, count });
  }
  return found;
};

/* "3 student enrollments, 2 exam papers" */
export const describeReferences = references =>
  references.map(({ table, count }) => `${count} ${table.replace(/_/g, " ")}`).join(", ");

/* 409 naming what blocks the delete, unless nothing does */
export const assertUnreferenced = async (dbc, table, id, { what, except } = {}) => {
  const references = await referencesTo(dbc, table, id, { except });
  if (references.length) {
    throw conflict(
      `${what} cannot be deleted: it is used by ${describeReferences(references)}. Remove those first, or keep it.`
    );
  }
};

/* A delete that a foreign key still refused (a row added meanwhile): 409 rather than 422 */
export const deletingRefused = (error, what) => {
  const code = error?.cause?.code ?? error?.code;
  if (code === "23503" && !databaseFailure(error)) {
    return conflict(`${what} cannot be deleted: other records use it. Remove those first, or keep it.`);
  }
  return error;
};
