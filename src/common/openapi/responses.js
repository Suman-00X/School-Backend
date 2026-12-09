import { getTableColumns } from "drizzle-orm";
import { z } from "../validation/zod.js";
import env from "../config/env.config.js";

/* Response contracts (AUD-174): what a route sends back, as a zod schema of the `data` in the
   success envelope ({ success, message, data, meta? }, common/http/responses.js).

     router.get("/", authorize(can.read), validate(rules.list), responds(out.studentPage), controller.list);

   A module keeps its response schemas next to its request validators
   (validators/<name>.responses.js). The OpenAPI document (docs/openapi.json, npm run
   docs:openapi) documents them, and the web app's TypeScript types are generated from it.
   In tests (NODE_ENV=test) every 2xx JSON answer of such a route is checked against its
   schema; mismatches are collected in `responseViolations` and fail the e2e contract suite,
   so the document cannot drift from what the API really sends.

   Schemas describe the JSON on the wire: ids and dates are strings, amounts numbers.
   Undeclared extra fields are allowed (and not documented). */

/* A schema documented once, as components/schemas/<name> */
export const named = (name, schema) => schema.meta({ id: name });

/* Building blocks for the JSON the API sends */
export const wire = {
  id: () => z.uuid(),
  /* MongoDB documents (audit entries, messages, files…) */
  objectId: () => z.string().regex(/^[0-9a-f]{24}$/),
  /* A timestamp as JSON.stringify writes a Date: "2026-06-01T09:30:00.000Z" */
  dateTime: () => z.iso.datetime({ offset: true }),
  /* A calendar date: "2026-06-01" */
  date: () => z.iso.date(),
  /* Money: a number with at most 2 decimals (common/money) */
  money: () => z.number(),
  /* A person's name as most lists show it */
  personName: () => z.object({ firstName: z.string(), lastName: z.string() })
};

/* A row of a module table with the standard columns (common/database/columns.js baseColumns)
   plus its own fields */
export const record = shape =>
  z.object({
    id: wire.id(),
    tenantId: wire.id(),
    isActive: z.boolean(),
    createdAt: wire.dateTime(),
    /* The record's version: send it back as If-Match when editing */
    updatedAt: wire.dateTime(),
    ...shape
  });

/* A column as the API sends it (drizzle columnType → JSON); null when the column may be null */
const COLUMN_WIRE = {
  PgUUID: () => wire.id(),
  PgText: column => (column.enumValues ? z.enum(column.enumValues) : z.string()),
  PgVarchar: column => (column.enumValues ? z.enum(column.enumValues) : z.string()),
  PgEnumColumn: column => z.enum(column.enumValues),
  PgBoolean: () => z.boolean(),
  PgInteger: () => z.number().int(),
  PgSmallInt: () => z.number().int(),
  PgBigInt53: () => z.number().int(),
  PgSerial: () => z.number().int(),
  PgNumericNumber: () => z.number(),
  /* numeric in string mode */
  PgNumeric: () => z.string(),
  PgDateString: () => wire.date(),
  PgTimestamp: () => wire.dateTime(),
  /* "09:30:00" */
  PgTime: () => z.string(),
  PgJsonb: () => z.unknown(),
  PgJson: () => z.unknown()
};
const SECRET_COLUMNS = new Set(["passwordHash", "refreshHash", "previousRefreshHash", "tokenHash"]);
const columnWire = column => {
  const build =
    column.columnType === "PgArray"
      ? () => z.array((COLUMN_WIRE[column.baseColumn.columnType] ?? (() => z.unknown()))(column.baseColumn))
      : COLUMN_WIRE[column.columnType];
  if (!build) throw new Error(`OpenAPI: no wire type for column type ${column.columnType}`);
  const schema = build(column);
  return column.notNull ? schema : schema.nullable();
};

/* A row of a drizzle table as a repository read sends it (every column; secret columns never
   leave the API, common/http/json.js). Pass `omit` for columns a route leaves out and extend
   the result for joined fields:
     named("Book", tableRow(books).extend({ copies: CopyCounts })) */
export const tableRow = (table, { omit = [] } = {}) =>
  z.object(
    Object.fromEntries(
      Object.entries(getTableColumns(table))
        .filter(([key]) => !SECRET_COLUMNS.has(key) && !omit.includes(key))
        .map(([key, column]) => [key, columnWire(column)])
    )
  );

/* page/limit/total/totalPages of a paginated list (repository lists, paginated()) */
export const listMeta = named(
  "ListMeta",
  z.object({ page: z.number().int(), limit: z.number().int(), total: z.number().int(), totalPages: z.number().int() })
);

/* Mismatches found while the tests ran: { route, status, issues } */
export const responseViolations = [];
const seen = new Set();

const checking = env.isTest && process.env.RESPONSE_CONTRACT !== "off";

const recordViolation = (route, status, issues) => {
  const key = `${route} ${issues.join("|")}`;
  if (seen.has(key)) return;
  seen.add(key);
  responseViolations.push({ route, status, issues });
};

/* Route marker: the route answers 2xx with `data` matching the schema.
   - page: true      a paginated list (data is the page's rows, meta is ListMeta)
   - meta: schema    another meta object (okPage reports)
   - status          the success status, when it is not the default (201 for POST, else 200);
                     a list when the route answers with more than one ([201, 200])
   - description     the success response's description */
export const responds = (data, { page = false, meta, status, description } = {}) => {
  const metaSchema = page ? listMeta : meta;
  const envelope = z.object({
    success: z.literal(true),
    message: z.string(),
    data,
    ...(metaSchema && { meta: metaSchema })
  });

  const handler = (req, res, next) => {
    if (checking) {
      const json = res.json.bind(res);
      res.json = body => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          /* What the client receives: Dates become strings, undefined fields disappear */
          const result = envelope.safeParse(JSON.parse(JSON.stringify(body ?? null)));
          if (!result.success) {
            recordViolation(
              `${req.method} ${req.routePattern ?? req.originalUrl}`,
              res.statusCode,
              result.error.issues.slice(0, 5).map(i => `${i.path.join(".") || "(body)"}: ${i.message}`)
            );
          }
        }
        return json(body);
      };
    }
    next();
  };
  handler.__response = { data, meta: metaSchema, status, description };
  return handler;
};
