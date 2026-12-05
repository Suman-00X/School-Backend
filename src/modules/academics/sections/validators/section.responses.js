import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { CLASS_LEVEL_KEYS } from "../../shared/constants/academic.constants.js";

/* What /api/v1/academics/sections answers (AUD-174) */

const sectionFields = {
  academicYearId: wire.id(),
  classId: wire.id(),
  sectionName: z.string(),
  capacity: z.number().int().nullable(),
  classTeacherId: wire.id().nullable(),
  /* Stands in for the class teacher (daily registers, the section's scope; not report cards) */
  deputyClassTeacherId: wire.id().nullable(),
  description: z.string().nullable()
};

/* The API gives only the employee code; names come from /users/teachers */
const SectionTeacherRef = named("SectionTeacherRef", z.object({ id: wire.id(), employeeCode: z.string() }).nullable());

/* A created or updated section (without its class and teachers) */
export const Section = named("Section", record(sectionFields));

/* A section as lists and the detail show it */
export const SectionDetail = named(
  "SectionDetail",
  record({
    ...sectionFields,
    class: z.object({
      id: wire.id(),
      level: z.enum(CLASS_LEVEL_KEYS).nullable(),
      className: z.string(),
      classOrder: z.number().int()
    }),
    classTeacher: SectionTeacherRef,
    deputyClassTeacher: SectionTeacherRef
  })
);

export const sectionResponses = {
  one: Section,
  created: z.array(Section),
  detail: SectionDetail,
  many: z.array(SectionDetail),
  removed: z.null()
};
