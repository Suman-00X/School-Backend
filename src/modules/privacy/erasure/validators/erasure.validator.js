import { z } from "../../../../common/validation/zod.js";
import { id, idParams, listQuery } from "../../../../common/validation/schemas.js";
import {
  ERASURE_REASONS,
  ERASURE_SUBJECT_TYPES,
  STATUTORY_RECORD_KINDS
} from "../../shared/constants/privacy.constants.js";

const subject = { subjectType: z.enum(ERASURE_SUBJECT_TYPES), subjectId: id() };

export const erasureValidators = {
  preview: { query: z.object(subject) },
  erase: {
    body: z.object({
      ...subject,
      reason: z.enum(ERASURE_REASONS),
      /* A reference such as the request's ticket number: never a description of the person */
      reference: z
        .string()
        .trim()
        .regex(/^[\w ./#-]{1,60}$/, "must be a short reference such as a ticket number")
        .optional(),
      /* Student only: also erase parents left with no other child at the school */
      includeParents: z.boolean().default(false),
      /* Typed by the administrator: the step cannot be undone */
      confirm: z.literal("ERASE", { error: () => "Type ERASE to confirm: an erasure cannot be undone" })
    })
  },
  list: { query: listQuery({ subjectType: z.enum(ERASURE_SUBJECT_TYPES).optional() }) },
  listStatutory: {
    query: listQuery({
      kind: z.enum(STATUTORY_RECORD_KINDS).optional(),
      subjectCode: z.string().trim().max(40).optional()
    })
  },
  getStatutory: { params: idParams("recordId") }
};
