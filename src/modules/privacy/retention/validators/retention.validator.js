import { z } from "../../../../common/validation/zod.js";
import { listQuery } from "../../../../common/validation/schemas.js";
import { CONFIGURABLE_RETENTION_KEYS } from "../../shared/constants/privacy.constants.js";

export const retentionValidators = {
  listRuns: { query: listQuery({ dataClass: z.enum(CONFIGURABLE_RETENTION_KEYS).optional() }) },
  /* Every class, or the ones named */
  run: { body: z.object({ dataClasses: z.array(z.enum(CONFIGURABLE_RETENTION_KEYS)).min(1).optional() }) }
};
