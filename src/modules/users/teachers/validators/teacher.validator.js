import { z } from "../../../../common/validation/zod.js";
import {
  idParams,
  listQuery,
  nonNegativeInt,
  optionalText,
  patchBody,
  searchParam
} from "../../../../common/validation/schemas.js";
import { employmentSchema, optionalNumber, personSchema } from "../../shared/validators/person.validator.js";

const profileSchema = employmentSchema.extend({
  experienceYears: optionalNumber(nonNegativeInt().max(60)),
  department: optionalText(100),
  designation: optionalText(100)
});

const params = idParams("teacherId");

export const teacherValidators = {
  create: { body: z.object({ user: personSchema, profile: profileSchema.default({}) }) },
  /* search: name, email, phone or employee code */
  list: {
    query: listQuery(
      { search: searchParam() },
      { sort: ["name", "employeeCode", "qualification", "joiningDate", "createdAt"] }
    )
  },
  getById: { params },
  update: { params, body: patchBody(profileSchema) }
};
