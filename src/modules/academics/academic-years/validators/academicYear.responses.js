import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { academicYears } from "../models/academicYear.schema.js";

/* What /api/v1/academics/academic-years answers (AUD-174) */
export const AcademicYear = named(
  "AcademicYear",
  tableRow(academicYears).extend({
    /* 0 = Sunday … 6 = Saturday */
    weeklyOffDays: z.array(z.number().int()),
    /* Saturdays of the month that are off: 1 = first … 5 = fifth ([2] = second Saturday) */
    offSaturdays: z.array(z.number().int()),
    /* When it stopped being current; its teachers keep it for a grace period */
    currentUntil: z.iso.datetime({ offset: true }).nullable(),
    /* Archived years are read-only */
    archivedAt: z.iso.datetime({ offset: true }).nullable()
  })
);

export const academicYearResponses = {
  one: AcademicYear,
  many: z.array(AcademicYear),
  removed: z.null()
};
