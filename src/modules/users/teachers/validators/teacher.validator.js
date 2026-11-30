import { z } from "../../../../common/validation/zod.js";
import { idParams, listQuery, nonNegativeInt, patchBody, searchParam } from "../../../../common/validation/schemas.js";
import { employmentSchema, personSchema } from "../../shared/validators/person.validator.js";

const profileSchema = employmentSchema.extend({
  experienceYears: nonNegativeInt().max(60).optional()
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
