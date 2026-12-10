import { z } from "./zod.js";

/* Building blocks shared by every module's validators */

export const id = () => z.uuid();

export const text = (max = 255) => z.string().trim().min(1).max(max);

/* Optional free text. null clears it (a PATCH), and a blank one ("", "   ") is stored as
   null too, never as "" (AUD-133); omitted leaves it as it is */
export const optionalText = (max = 1000) =>
  z
    .string()
    .trim()
    .max(max)
    .overwrite(value => (value === "" ? null : value))
    .nullable()
    .optional();

/* The name of a record people pick from a list ("Class 1", "Tuition", "Boys Hostel"):
   trimmed, inner runs of spaces collapsed to one. Pair it with a unique index on
   lower(column) so names that differ only in case or spacing cannot both exist. */
export const name = (max = 100) =>
  z
    .string()
    .trim()
    .overwrite(value => value.replace(/\s+/g, " "))
    .min(1)
    .max(max);

/* A short identifier ("MA01", "TUITION", "RT-01"): trimmed and upper-cased, then checked
   against `pattern` (by default 2-20 letters, digits, - or _, starting with a letter or digit) */
export const code = (
  pattern = /^[A-Z0-9][A-Z0-9_-]{1,19}$/,
  message = "must be 2-20 letters, digits, - or _, starting with a letter or digit"
) => z.string().trim().toUpperCase().regex(pattern, message);

export const email = () => z.string().trim().toLowerCase().pipe(z.email());

export const phone = () =>
  z
    .string()
    .trim()
    .regex(/^[+0-9 ()-]{5,20}$/, "must be a valid phone number");

/* "2026-06-01". A value that is no date stops there: checks added after it ("cannot be in the
   future") never run on it, so "31/02/2015" gets the one message that applies */
export const date = () => z.iso.date({ abort: true });

/* A time of day, "09:30" or "09:30:00"; `example` is shown in the error message */
export const timeOfDay = (example = "09:30") =>
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, `must be a time like ${example}`);

/* A MongoDB document id (24 hex characters) */
export const objectId = () => z.string().regex(/^[0-9a-f]{24}$/, "must be a valid id");

export const positiveInt = () => z.coerce.number().int().positive();

export const nonNegativeInt = () => z.coerce.number().int().min(0);

/* Path params: idParams("classId") -> { classId: uuid } */
export const idParams = (...names) => z.object(Object.fromEntries(names.map(name => [name, id()])));

/* ?page=&limit= on every list endpoint */
export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

/* ?sort=field or field:asc / field:desc, one of `fields` (the service maps each to a column
   with sortOrder, common/database/sorting.js). An unknown field is refused, not ignored. */
export const sortParam = fields =>
  z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9]*(:(asc|desc))?$/, "must be a field name, optionally followed by :asc or :desc")
    .refine(value => fields.includes(value.split(":")[0]), { message: `can sort by ${fields.join(", ")}` })
    .optional();

/* Free-text search (one name for it everywhere: `search`) */
export const searchParam = (max = 100) => z.string().trim().max(max).optional();

/* List query with extra filters; { sort: [fields] } adds ?sort= */
export const listQuery = (filters = {}, { sort } = {}) =>
  paginationQuery.extend(sort?.length ? { ...filters, sort: sortParam(sort) } : filters);

/* PATCH bodies: all fields optional, but at least one must be sent */
export const patchBody = schema =>
  schema.partial().refine(body => Object.keys(body).length > 0, {
    message: "must include at least one field to update"
  });

/* Bulk bodies: { [key]: [item, ...] }. `unique`: items that must not repeat within the
   request, e.g. [{ field: "sectionName", key: s => `${s.classId}|${s.sectionName}` }];
   a repeat is reported on that item's field ("sections.1.sectionName repeats sections.0"). */
export const bulkBody = (key, itemSchema, { max = 200, unique = [] } = {}) =>
  z.object({
    [key]: z
      .array(itemSchema)
      .min(1)
      .max(max)
      .superRefine((items, ctx) => {
        for (const rule of unique) {
          const seen = new Map();
          items.forEach((item, index) => {
            const value = rule.key(item);
            if (value === undefined || value === null) return;
            if (seen.has(value)) {
              ctx.addIssue({
                code: "custom",
                path: [index, rule.field],
                message: `repeats ${key}.${seen.get(value)} in this request`
              });
            } else seen.set(value, index);
          });
        }
      })
  });

/* Optimistic concurrency in a body: a record's version as the client read it (its updatedAt,
   "2026-11-30T09:15:02.123Z"); null: the client saw no record yet. Single-record PATCHes send
   it in If-Match instead (http/preconditions.js). */
export const version = () => z.iso.datetime({ offset: true }).nullable().optional();

/* "Today" somewhere on Earth (UTC+14): a validator cannot know the school's time zone, so a
   date up to this one is not refused as being in the future */
const latestToday = () => new Date(Date.now() + 14 * 3600 * 1000).toISOString().slice(0, 10);

/* A date of birth: 1900-01-01 or later, and not in the future */
export const birthDate = () =>
  date()
    .refine(value => value >= "1900-01-01", "must be on or after 1900-01-01")
    .refine(value => value <= latestToday(), "cannot be in the future");
