import { z } from "../../../../common/validation/zod.js";
import { listQuery } from "../../../../common/validation/schemas.js";
import { IMPORT_STATUSES, IMPORT_TYPES } from "../models/importJob.model.js";

/* field -> sheet column header (null unmaps a field); the service checks the fields are the import's */
const mapping = z.record(
  z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9]{0,49}$/, "must be a field name"),
  z.string().trim().min(1).max(200).nullable()
);

/* Multipart forms carry the mapping as a JSON string */
const mappingField = z
  .string()
  .transform((text, ctx) => {
    try {
      return JSON.parse(text);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a JSON object" });
      return z.NEVER;
    }
  })
  .pipe(mapping);

const importParams = z.object({ importId: z.string().regex(/^[0-9a-f]{24}$/, "must be a valid import id") });

/* The upload of one kind: its options arrive in the query or as form fields */
export const uploadValidator = definition => ({
  query: definition.uploadOptions.partial(),
  body: definition.uploadOptions.partial().extend({ mapping: mappingField.optional() })
});

export const importValidators = {
  updateMapping: { params: importParams, body: z.object({ mapping }) },
  list: { query: listQuery({ status: z.enum(IMPORT_STATUSES).optional(), type: z.enum(IMPORT_TYPES).optional() }) },
  getById: { params: importParams }
};
