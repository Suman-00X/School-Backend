import { z } from "../../../../common/validation/zod.js";
import { id, idParams, listQuery, name, optionalText, patchBody, text } from "../../../../common/validation/schemas.js";
import { ITEM_TYPES } from "../../shared/constants/library.constants.js";
import { booleanQuery, isbn } from "../../shared/utils/schemas.util.js";

/* Optional; on a PATCH null (or "") clears it */
const clearable = schema =>
  z.preprocess(v => (typeof v === "string" && !v.trim() ? null : v), schema.nullable().optional());

const fields = z.object({
  title: text(300),
  subtitle: optionalText(300),
  authors: z.array(text(200)).max(20).default([]),
  /* Hyphens and spaces are accepted and removed; null clears it */
  isbn: isbn().nullable().optional(),
  publisher: optionalText(200),
  publishedYear: clearable(
    z
      .number()
      .int()
      .min(1000)
      .refine(year => year <= new Date().getFullYear() + 1, { message: "must not be in the future" })
  ),
  edition: optionalText(50),
  language: optionalText(50),
  category: clearable(name(100)),
  itemType: z.enum(ITEM_TYPES).optional(),
  subjectId: id().nullable().optional(),
  shelfLocation: optionalText(50),
  description: optionalText(2000),
  internalNotes: optionalText(2000)
});

const params = idParams("bookId");

/* search: title, author, ISBN… (`q` is the older name of the same filter) */
const search = listQuery(
  {
    search: z.string().trim().min(1).max(100).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    category: z.string().trim().min(1).max(100).optional(),
    subjectId: id().optional(),
    itemType: z.enum(ITEM_TYPES).optional(),
    available: booleanQuery()
  },
  { sort: ["title", "author", "category", "publishedYear", "createdAt"] }
);

export const bookValidators = {
  create: { body: fields },
  list: { query: search },
  getById: { params },
  /* `authors` has a default; drop it so a PATCH never resets the authors */
  update: { params, body: patchBody(fields.extend({ authors: z.array(text(200)).max(20) })) },
  remove: { params },
  catalogue: { query: search },
  catalogueEntry: { params }
};
