import { z } from "../../../../common/validation/zod.js";
import { id, idParams, listQuery, optionalText, patchBody, text } from "../../../../common/validation/schemas.js";
import {
  ADMISSION_TYPES,
  ENROLLMENT_STATUSES,
  ADMISSION_NUMBER_SERIES,
  ROLL_NUMBER_ORDERS
} from "../../shared/constants/academic.constants.js";

/* A full section (AUD-053): an administrator places a student over its capacity with a reason */
const capacityOverrideReason = () => text(500).optional();

const editable = z.object({
  sectionId: id(),
  rollNumber: text(20),
  status: z.enum(ENROLLMENT_STATUSES),
  admissionType: z.enum(ADMISSION_TYPES),
  description: optionalText(),
  capacityOverrideReason: capacityOverrideReason()
});

export const enrollmentValidators = {
  listPromotions: { query: listQuery({ fromSectionId: id().optional() }) },
  undoPromotion: { params: idParams("promotionId") },
  create: {
    body: z.object({
      studentId: id(),
      sectionId: id(),
      rollNumber: text(20).optional(),
      admissionType: z.enum(ADMISSION_TYPES).default("NEW"),
      description: optionalText(),
      capacityOverrideReason: capacityOverrideReason()
    })
  },
  list: { query: listQuery({ sectionId: id() }) },
  /* ageToleranceYears: the admission age rule's slack, in years (null: no age rule) */
  updatePolicy: {
    body: patchBody(
      z.object({
        rollNumberOrder: z.enum(ROLL_NUMBER_ORDERS),
        ageToleranceYears: z.number().int().min(0).max(10).nullable(),
        /* AUD-031: CONTINUOUS carries one series (prefix + serial padded to width) across years;
           next restarts it at that number */
        admissionNumbers: z
          .object({
            series: z.enum(ADMISSION_NUMBER_SERIES).optional(),
            prefix: z
              .string()
              .trim()
              .toUpperCase()
              .max(20)
              .regex(/^[A-Z0-9/._-]*$/, "may hold letters, digits and / . _ - only")
              .optional(),
            width: z.number().int().min(1).max(10).optional(),
            next: z.number().int().min(1).max(999_999_999).optional()
          })
          .refine(value => Object.keys(value).length > 0, "needs at least one of series, prefix, width or next")
      })
    )
  },
  /* Exactly one of sectionId, classId or all: true (sections of the selected year) */
  assignRollNumbers: {
    body: z
      .object({
        sectionId: id().optional(),
        classId: id().optional(),
        all: z.literal(true).optional(),
        /* Preview: the new order, nothing saved */
        dryRun: z.boolean().default(false)
      })
      .refine(body => [body.sectionId, body.classId, body.all].filter(Boolean).length === 1, {
        message: "must name exactly one of sectionId, classId or all: true"
      })
  },
  update: { params: idParams("enrollmentId"), body: patchBody(editable) },
  promoteSection: {
    body: z
      .object({
        fromSectionId: id(),
        toAcademicYearId: id(),
        toSectionId: id(),
        overrides: z
          .array(
            z
              .object({
                studentId: id(),
                action: z.enum(["PROMOTE", "REPEAT", "LEAVE"]),
                /* PROMOTE: a different target section; REPEAT: required */
                toSectionId: id().optional()
              })
              .refine(o => o.action !== "REPEAT" || o.toSectionId, {
                path: ["toSectionId"],
                message: "is required when the student repeats"
              })
          )
          .max(200)
          .default([]),
        /* For every student placed in a full section */
        capacityOverrideReason: capacityOverrideReason(),
        /* Required before the source year has ended (AUD-061) */
        confirmEarly: z.boolean().default(false)
      })
      .refine(body => new Set(body.overrides.map(o => o.studentId)).size === body.overrides.length, {
        path: ["overrides"],
        message: "must not list the same student twice"
      })
  },
  promote: {
    body: z
      .object({
        studentId: id(),
        fromAcademicYearId: id(),
        toAcademicYearId: id(),
        toSectionId: id(),
        admissionType: z.enum(ADMISSION_TYPES).default("PROMOTED"),
        capacityOverrideReason: capacityOverrideReason(),
        /* Required before the source year has ended (AUD-061) */
        confirmEarly: z.boolean().default(false)
      })
      .refine(body => body.fromAcademicYearId !== body.toAcademicYearId, {
        path: ["toAcademicYearId"],
        message: "must differ from fromAcademicYearId"
      })
  }
};
