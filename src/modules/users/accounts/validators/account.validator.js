import { z } from "../../../../common/validation/zod.js";
import { idParams, listQuery, patchBody, searchParam } from "../../../../common/validation/schemas.js";
import { ALL_ROLES } from "../../../../common/auth/roles.js";
import { USER_STATUSES } from "../../shared/constants/user.constants.js";
import { accountUpdateSchema } from "../../shared/validators/person.validator.js";

const params = idParams("userId");

export const accountValidators = {
  /* status=INACTIVE lists the deactivated accounts */
  list: {
    query: listQuery(
      {
        role: z.enum(ALL_ROLES).optional(),
        status: z.enum(USER_STATUSES).optional(),
        /* search: name, email or phone */
        search: searchParam()
      },
      { sort: ["name", "email", "role", "status", "createdAt"] }
    )
  },
  getById: { params },
  update: { params, body: patchBody(accountUpdateSchema) },
  deactivate: { params },
  restore: { params },
  /* Employee roles only: students and parents keep theirs (the service explains a refusal) */
  changeRole: { params, body: z.object({ role: z.enum(ALL_ROLES) }) }
};
