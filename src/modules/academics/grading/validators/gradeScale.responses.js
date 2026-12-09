import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { gradeBands, gradeScales } from "../models/gradeScale.schema.js";

/* What /api/v1/academics/grade-scales answers (AUD-174) */
export const GradeScale = named("GradeScale", tableRow(gradeScales).extend({ bands: z.array(tableRow(gradeBands)) }));

/* A ready-made scale to start from */
export const GradeScaleTemplate = named(
  "GradeScaleTemplate",
  z.object({
    key: z.string(),
    name: z.string(),
    description: z.string(),
    maxGradePoint: z.number().nullable(),
    bands: z.array(
      z.object({
        grade: z.string(),
        minPercent: z.number(),
        maxPercent: z.number(),
        gradePoint: z.number().nullable(),
        remark: z.string().optional(),
        isPassing: z.boolean()
      })
    )
  })
);

export const gradeScaleResponses = {
  one: GradeScale,
  many: z.array(GradeScale),
  templates: z.array(GradeScaleTemplate),
  removed: z.null()
};
