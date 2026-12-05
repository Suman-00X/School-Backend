import { z } from "../../../../common/validation/zod.js";
import { id, idParams, listQuery, patchBody, text } from "../../../../common/validation/schemas.js";
import { RAISER_GROUPS } from "../../shared/constants/helpdesk.constants.js";
import { unique } from "../../../../common/utils/collection.util.js";

/* No defaults: a PATCH must not fill in fields it did not send (the service defaults a new FAQ) */
const fields = z.object({
  question: text(200),
  /* Plain text; blank lines between paragraphs */
  answer: text(5000),
  /* null: a general FAQ (shown with every category) */
  categoryId: id().nullable(),
  /* Who reads it: parents, students, teachers, non-teaching staff */
  audience: z.array(z.enum(RAISER_GROUPS)).min(1).max(RAISER_GROUPS.length).transform(unique),
  isPublished: z.boolean(),
  sortOrder: z.number().int().min(0).max(10000)
});

const params = idParams("faqId");
const search = z.string().trim().max(150).optional();

export const faqValidators = {
  list: {
    query: listQuery({ q: search, categoryId: id().optional(), status: z.enum(["PUBLISHED", "DRAFT"]).optional() })
  },
  create: { body: fields.partial({ categoryId: true, isPublished: true, sortOrder: true }) },
  getById: { params },
  update: { params, body: patchBody(fields) },
  remove: { params }
};

/* Readers (the raiser routes) */
export const readerFaqValidators = {
  /* categoryId: that category's FAQs and the general ones; q: words of a question or a subject */
  list: {
    query: z.object({
      q: search,
      categoryId: id().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(200)
    })
  },
  vote: { params, body: z.object({ helpful: z.boolean() }) }
};
