import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { libraryPolicies } from "../models/libraryPolicy.schema.js";

/* What /api/v1/library/policy answers (AUD-174) */
export const LibraryPolicy = named(
  "LibraryPolicy",
  tableRow(libraryPolicies).extend({
    /* Fields the school still has to set, e.g. ["fineBlockThreshold"] */
    setupNeeded: z.array(z.string())
  })
);

export const libraryPolicyResponses = { one: LibraryPolicy };
