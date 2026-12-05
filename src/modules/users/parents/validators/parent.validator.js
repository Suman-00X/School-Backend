import { z } from "../../../../common/validation/zod.js";
import { idParams, listQuery, optionalText, patchBody, searchParam } from "../../../../common/validation/schemas.js";
import { optionalNumber, parentPersonSchema } from "../../shared/validators/person.validator.js";

export const parentProfileSchema = z.object({
  occupation: optionalText(100),
  annualIncome: optionalNumber(z.coerce.number().min(0).max(9_999_999_999)),
  description: optionalText()
});

const params = idParams("parentId");

export const parentValidators = {
  create: { body: z.object({ user: parentPersonSchema, profile: parentProfileSchema.default({}) }) },
  /* search: name, email, phone or parent code */
  list: { query: listQuery({ search: searchParam() }, { sort: ["name", "parentCode", "createdAt"] }) },
  getById: { params },
  update: { params, body: patchBody(parentProfileSchema) }
};
