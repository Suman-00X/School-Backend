import { and, asc, desc, eq, getTableColumns, gt, lt } from "drizzle-orm";
import { db } from "./postgres.js";
import { staleVersion } from "../http/errors.js";
import { buildPageMeta } from "../utils/pagination.util.js";

/* Never writable through a repository */
const PROTECTED_FIELDS = new Set(["id", "tenantId", "createdAt", "updatedAt"]);

const writable = values =>
  Object.fromEntries(
    Object.entries(values ?? {}).filter(([key, value]) => !PROTECTED_FIELDS.has(key) && value !== undefined)
  );

/* Optimistic concurrency: a row's version is its updated_at, which every read returns as
   `updatedAt`. JSON carries milliseconds while PostgreSQL keeps microseconds, so a version
   matches a row whose updated_at is within the same millisecond. */
const instantOf = version => new Date(version).getTime();

/* SQL: the row is still at `version` */
export const atVersion = (table, version) =>
  and(gt(table.updatedAt, new Date(instantOf(version) - 1)), lt(table.updatedAt, new Date(instantOf(version) + 1)));

/* JS: is `updatedAt` (read from the database) the `version` a client sent? */
export const isVersion = (updatedAt, version) =>
  Boolean(updatedAt) && Math.abs(instantOf(updatedAt) - instantOf(version)) < 1;

/* Throw 409 VERSION_CONFLICT unless `row` is still at `version` (no version: no check) */
export const assertVersion = (row, version) => {
  if (version !== undefined && version !== null && row && !isVersion(row.updatedAt, version)) {
    throw staleVersion(row);
  }
};

/* Active rows of one tenant, plus extra conditions. Every read goes through this. */
export const scoped = (table, tenantId, ...conditions) =>
  and(eq(table.tenantId, tenantId), eq(table.isActive, true), ...conditions);

/* Tenant-scoped data access for one table.

     const classRepository = createRepository({ table: classes, queryKey: "classes" });

   - queryKey: the table's export name in the schema (enables `with` relations)
   - hiddenColumns: never returned (e.g. passwordHash)
   - orderBy: default list order (newest first if omitted)

   Every method takes tenantId first and an optional { dbc } to join a transaction. */
export const createRepository = ({ table, queryKey, hiddenColumns = [], orderBy }) => {
  const visibleColumns = Object.fromEntries(
    Object.entries(getTableColumns(table)).filter(([name]) => !hiddenColumns.includes(name))
  );
  const columnFilter = hiddenColumns.length ? Object.fromEntries(hiddenColumns.map(name => [name, false])) : undefined;
  const defaultOrder = orderBy ?? desc(table.createdAt);
  const relational = dbc => dbc.query[queryKey];
  /* Pages of a list are stable: rows that tie on the order (same date, same name) keep one
     order, by id, so paging never repeats or skips a row */
  const stableOrder = order =>
    typeof order === "function"
      ? (fields, operators) => [...[order(fields, operators)].flat(), asc(table.id)]
      : [...[order].flat(), asc(table.id)];

  const findFirst = async (dbc, where, relations) =>
    (await relational(dbc).findFirst({ where, columns: columnFilter, with: relations })) ?? null;

  return {
    table,

    /* scoped(table, tenantId, ...conditions) for custom queries */
    where: (tenantId, ...conditions) => scoped(table, tenantId, ...conditions),

    findById: (tenantId, id, { dbc = db, with: relations } = {}) =>
      findFirst(dbc, scoped(table, tenantId, eq(table.id, id)), relations),

    findOne: (tenantId, conditions = [], { dbc = db, with: relations } = {}) =>
      findFirst(dbc, scoped(table, tenantId, ...conditions), relations),

    exists: async (tenantId, conditions = [], { dbc = db } = {}) => {
      const [row] = await dbc
        .select({ id: table.id })
        .from(table)
        .where(scoped(table, tenantId, ...conditions))
        .limit(1);
      return Boolean(row);
    },

    count: (tenantId, conditions = [], { dbc = db } = {}) => dbc.$count(table, scoped(table, tenantId, ...conditions)),

    /* Every matching row, unpaginated (internal use: rosters, report cards) */
    findMany: (tenantId, { conditions = [], orderBy: order, with: relations, dbc = db } = {}) =>
      relational(dbc).findMany({
        where: scoped(table, tenantId, ...conditions),
        columns: columnFilter,
        with: relations,
        orderBy: order ?? defaultOrder
      }),

    /* -> { rows, meta: { page, limit, total, totalPages } }
       orderBy: the list's order (sortOrder(sort, columns) for a ?sort= the person chose);
       the row id is always the last tie-breaker */
    list: async (
      tenantId,
      { conditions = [], page = 1, limit = 20, orderBy: order, with: relations, dbc = db } = {}
    ) => {
      const where = scoped(table, tenantId, ...conditions);
      const [rows, total] = await Promise.all([
        relational(dbc).findMany({
          where,
          columns: columnFilter,
          with: relations,
          orderBy: stableOrder(order ?? defaultOrder),
          limit,
          offset: (page - 1) * limit
        }),
        dbc.$count(table, where)
      ]);
      return { rows, meta: buildPageMeta(page, limit, total) };
    },

    create: async (tenantId, values, { dbc = db } = {}) => {
      const [row] = await dbc
        .insert(table)
        .values({ ...writable(values), tenantId })
        .returning(visibleColumns);
      return row;
    },

    /* One INSERT statement: all rows or none */
    createMany: (tenantId, items, { dbc = db } = {}) =>
      dbc
        .insert(table)
        .values(items.map(item => ({ ...writable(item), tenantId })))
        .returning(visibleColumns),

    /* -> updated row, or null when no active row matched.
       expectedVersion: the `updatedAt` the client read. When the row has changed since, nothing
       is written and 409 VERSION_CONFLICT carries the current row (one UPDATE ... WHERE
       updated_at = version, so two writers that read the same version cannot both win).
       touch: write updated_at even with no column to change (the record's children changed),
       so the record gets a new version. */
    update: async (tenantId, id, values, { dbc = db, conditions = [], expectedVersion, touch = false } = {}) => {
      const where = scoped(table, tenantId, eq(table.id, id), ...conditions);
      const checked = expectedVersion ? and(where, atVersion(table, expectedVersion)) : where;
      const changes = writable(values);
      if (!Object.keys(changes).length && !touch) {
        const row = await findFirst(dbc, where);
        if (expectedVersion) assertVersion(row, expectedVersion);
        return row;
      }

      const [row] = await dbc
        .update(table)
        .set(Object.keys(changes).length ? changes : { updatedAt: new Date() })
        .where(checked)
        .returning(visibleColumns);
      if (!row && expectedVersion) {
        const current = await findFirst(dbc, where);
        if (current) throw staleVersion(current);
      }
      return row ?? null;
    },

    /* Sets is_active = false -> removed row, or null */
    softDelete: async (tenantId, id, { dbc = db } = {}) => {
      const [row] = await dbc
        .update(table)
        .set({ isActive: false })
        .where(scoped(table, tenantId, eq(table.id, id)))
        .returning(visibleColumns);
      return row ?? null;
    },

    /* Deletes the row for good (a record created by mistake that nothing uses: check with
       database/references.js first) -> the deleted row, or null */
    hardDelete: async (tenantId, id, { dbc = db } = {}) => {
      const [row] = await dbc
        .delete(table)
        .where(and(eq(table.tenantId, tenantId), eq(table.id, id)))
        .returning(visibleColumns);
      return row ?? null;
    },

    /* Sets is_active = false on every matching row -> removed rows */
    softDeleteWhere: (tenantId, conditions, { dbc = db } = {}) =>
      dbc
        .update(table)
        .set({ isActive: false })
        .where(scoped(table, tenantId, ...conditions))
        .returning(visibleColumns)
  };
};
