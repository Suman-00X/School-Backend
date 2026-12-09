import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { transportFeeSlabs } from "../models/feeSlab.schema.js";

/* What /api/v1/transport/fee-slabs answers (AUD-174) */
export const TransportFeeSlab = named(
  "TransportFeeSlab",
  tableRow(transportFeeSlabs).extend({
    /* How many active stops it prices (lists and edits; not on a new slab) */
    stops: z.number().int().optional()
  })
);

export const feeSlabResponses = { one: TransportFeeSlab, many: z.array(TransportFeeSlab), removed: z.null() };
