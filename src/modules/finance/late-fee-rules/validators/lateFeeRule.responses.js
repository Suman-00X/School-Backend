import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { lateFeeRules, lateFeeSlabs } from "../models/lateFeeRule.schema.js";

/* What /api/v1/finance/late-fee-rules answers (AUD-174): a rule with its slabs by days late */
export const LateFeeSlab = named("LateFeeSlab", tableRow(lateFeeSlabs));

export const LateFeeRule = named("LateFeeRule", tableRow(lateFeeRules).extend({ slabs: z.array(LateFeeSlab) }));

export const lateFeeRuleResponses = { one: LateFeeRule, many: z.array(LateFeeRule), removed: z.null() };
