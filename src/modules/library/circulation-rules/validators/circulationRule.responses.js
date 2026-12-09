import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { libraryCirculationRules } from "../models/circulationRule.schema.js";

/* What /api/v1/library/circulation-rules answers (AUD-174) */
export const CirculationRule = named(
  "CirculationRule",
  tableRow(libraryCirculationRules).extend({
    class: z.object({ id: wire.id(), className: z.string() }).nullable(),
    /* "students of Class 6 borrowing books" */
    appliesTo: z.string()
  })
);

export const circulationRuleResponses = { one: CirculationRule, many: z.array(CirculationRule), removed: z.null() };
