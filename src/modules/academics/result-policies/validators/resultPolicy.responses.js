import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { resultPolicies, resultPolicySubjects } from "../models/resultPolicy.schema.js";

/* What /api/v1/academics/result-policies answers (AUD-174) */
export const ResultPolicy = named(
  "ResultPolicy",
  tableRow(resultPolicies).extend({
    /* Per-subject rules: category, credits, mandatory, own pass mark */
    subjects: z.array(
      tableRow(resultPolicySubjects).extend({
        subject: z.object({ id: wire.id(), subjectName: z.string(), subjectCode: z.string() })
      })
    )
  })
);

export const resultPolicyResponses = {
  one: ResultPolicy,
  many: z.array(ResultPolicy),
  removed: z.null()
};
