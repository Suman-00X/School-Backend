import { z } from "../../../../common/validation/zod.js";
import { idParams, listQuery } from "../../../../common/validation/schemas.js";
import { remarkFilters, trendRange } from "../../../academics/behaviour-remarks/index.js";

export const portalBehaviourValidators = {
  list: { params: idParams("studentId"), query: listQuery(remarkFilters) },
  summary: { params: idParams("studentId") },
  trends: { params: idParams("studentId"), query: z.object(trendRange) },
  acknowledge: { params: idParams("studentId", "remarkId") }
};
