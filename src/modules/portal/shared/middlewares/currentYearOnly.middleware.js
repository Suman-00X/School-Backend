import { z } from "../../../../common/validation/zod.js";
import { badRequest, conflict, unprocessable } from "../../../../common/http/errors.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { ACADEMIC_YEAR_HEADER } from "../../../academics/shared/constants/academic.constants.js";

const uuid = z.uuid();

/* The 409 for a family's write in another year than the current one */
export const readOnlyYear = academicYear =>
  conflict(`Academic year ${academicYear.yearName} is read-only here: only the current year can be changed`);

/* For portal writes that pick their own year (leave by its dates, a remark or homework by its
   record): a family looking at another year (X-Academic-Year-Id naming a year that is not the
   current one) can't change anything there. No header: the write goes ahead as before. */
export const currentYearOnly = async (req, res, next) => {
  const requested = req.get(ACADEMIC_YEAR_HEADER);
  if (requested) {
    if (!uuid.safeParse(requested).success) throw badRequest("X-Academic-Year-Id header must be a valid id");
    const academicYear = await academicYearService.findById(req.context, requested);
    if (!academicYear) throw unprocessable("The academic year in X-Academic-Year-Id does not exist");
    if (!academicYear.isCurrent) throw readOnlyYear(academicYear);
  }
  next();
};

currentYearOnly.__openapi = {
  parameters: [
    {
      name: "X-Academic-Year-Id",
      in: "header",
      required: false,
      description:
        "The year the family is looking at. Any year other than the current one is refused with 409 (read-only).",
      schema: { type: "string", format: "uuid" }
    }
  ]
};
