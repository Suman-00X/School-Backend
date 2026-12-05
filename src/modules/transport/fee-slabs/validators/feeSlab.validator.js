import { z } from "../../../../common/validation/zod.js";
import { idParams, listQuery, name, optionalText, patchBody } from "../../../../common/validation/schemas.js";

const fields = z.object({
  name: name(100),
  monthlyFee: z.number().min(0).max(1_000_000).multipleOf(0.01),
  description: optionalText(500)
});

const params = idParams("feeSlabId");

export const feeSlabValidators = {
  create: { body: fields },
  list: { query: listQuery() },
  update: { params, body: patchBody(fields) },
  remove: { params }
};
