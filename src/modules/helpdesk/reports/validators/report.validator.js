import { z } from "../../../../common/validation/zod.js";
import { date } from "../../../../common/validation/schemas.js";

export const reportValidators = {
  summary: { query: z.object({ from: date().optional(), to: date().optional() }) }
};
