import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { CLASS_LEVEL_KEYS } from "../../shared/constants/academic.constants.js";

/* What /api/v1/academics/classes answers (AUD-174) */
export const SchoolClass = named(
  "SchoolClass",
  record({
    /* null: a class created before levels existed, with its own name and order */
    level: z.enum(CLASS_LEVEL_KEYS).nullable(),
    className: z.string(),
    classOrder: z.number().int(),
    description: z.string().nullable(),
    studentLogin: z.boolean()
  })
);

export const ClassLevel = named(
  "ClassLevel",
  z.object({
    level: z.enum(CLASS_LEVEL_KEYS),
    className: z.string(),
    classOrder: z.number().int(),
    created: z.boolean(),
    /* null when not created yet, or (teachers) not one of their classes */
    classId: wire.id().nullable()
  })
);

export const classResponses = {
  one: SchoolClass,
  many: z.array(SchoolClass),
  levels: z.array(ClassLevel),
  removed: z.null()
};
