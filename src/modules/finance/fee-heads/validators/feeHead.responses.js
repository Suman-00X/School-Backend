import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { feeHeads } from "../models/feeHead.schema.js";

/* What /api/v1/finance/fee-heads answers (AUD-174) */
export const FeeHead = named("FeeHead", tableRow(feeHeads));

/* Lists, the detail and a new head: inUse, a fee structure, concession or invoice names it
   (it cannot be removed) */
export const FeeHeadUsage = named("FeeHeadUsage", FeeHead.extend({ inUse: z.boolean() }));

export const feeHeadResponses = {
  one: FeeHeadUsage,
  updated: FeeHead,
  many: z.array(FeeHeadUsage),
  removed: z.null()
};
