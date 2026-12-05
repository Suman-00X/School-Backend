import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import {
  ADMISSION_NUMBER_SERIES,
  ADMISSION_TYPES,
  ENROLLMENT_STATUSES,
  ROLL_NUMBER_ORDERS
} from "../../shared/constants/academic.constants.js";

/* What /api/v1/academics/enrollments answers (AUD-174) */

const enrollmentFields = {
  academicYearId: wire.id(),
  studentId: wire.id(),
  sectionId: wire.id(),
  rollNumber: z.string(),
  /* null on rows from before admission types were kept */
  admissionType: z.enum(ADMISSION_TYPES).nullable(),
  status: z.enum(ENROLLMENT_STATUSES),
  description: z.string().nullable(),
  /* Placed in a full section by an administrator: why, who (account id) and when */
  capacityOverrideReason: z.string().nullable(),
  capacityOverriddenBy: wire.id().nullable(),
  capacityOverriddenAt: wire.dateTime().nullable()
};

/* A created or changed enrollment (without the student and section) */
export const Enrollment = named("Enrollment", record(enrollmentFields));

/* An enrollment as the section roster (GET /enrollments) shows it */
export const EnrollmentRow = named(
  "EnrollmentRow",
  record({
    ...enrollmentFields,
    student: z.object({
      id: wire.id(),
      studentCode: z.string(),
      admissionNumber: z.string(),
      user: wire.personName()
    }),
    section: z.object({ id: wire.id(), sectionName: z.string() })
  })
);

/* POST /promotions: the new enrollment */
export const Promotion = named(
  "Promotion",
  record({
    ...enrollmentFields,
    /* To undo it (DELETE /promotions/:promotionId) */
    promotionBatchId: wire.id(),
    /* Promoted before the old year ended: the student stays in the old section until the new year is current */
    deferred: z.boolean()
  })
);

/* POST /promotions/bulk */
export const SectionPromotion = named(
  "SectionPromotion",
  z.object({
    promoted: z.number().int(),
    repeated: z.number().int(),
    left: z.number().int(),
    skipped: z.array(z.object({ studentId: wire.id(), reason: z.string() })),
    deferred: z.boolean(),
    /* null when nobody was moved */
    promotionBatchId: wire.id().nullable(),
    fromYearName: z.string(),
    toYearName: z.string(),
    enrollments: z.array(Enrollment)
  })
);

const PromotionAction = z.enum(["PROMOTE", "REPEAT", "LEAVE"]);

/* A promotion as kept for undoing it */
export const PromotionBatch = named(
  "PromotionBatch",
  z.object({
    id: wire.id(),
    fromAcademicYearId: wire.id(),
    toAcademicYearId: wire.id(),
    /* null: a single student's promotion */
    fromSectionId: wire.id().nullable(),
    toSectionId: wire.id(),
    deferred: z.boolean(),
    /* When the old enrollments were closed (null: still open, deferred) */
    sourcesClosedAt: wire.dateTime().nullable(),
    createdAt: wire.dateTime(),
    createdBy: wire.id().nullable(),
    undoneAt: wire.dateTime().nullable(),
    counts: z.object({ promoted: z.number().int(), repeated: z.number().int(), left: z.number().int() }),
    items: z.array(
      z.object({
        studentId: wire.id(),
        action: PromotionAction,
        sourceEnrollmentId: wire.id(),
        /* null for LEAVE */
        targetEnrollmentId: wire.id().nullable()
      })
    )
  })
);

export const PromotionUndone = named(
  "PromotionUndone",
  PromotionBatch.extend({
    /* New enrollments removed, and old ones open again */
    removed: z.number().int(),
    reopened: z.number().int()
  })
);

/* The school's roll-number rule, admission age rule and admission-number series */
export const EnrollmentPolicy = named(
  "EnrollmentPolicy",
  z.object({
    rollNumberOrder: z.enum(ROLL_NUMBER_ORDERS),
    /* A class takes students of its usual age give or take this many years; null: no age rule */
    ageToleranceYears: z.number().int().nullable(),
    admissionNumbers: z.object({
      series: z.enum(ADMISSION_NUMBER_SERIES),
      prefix: z.string(),
      width: z.number().int(),
      /* What the next admission gets (CONTINUOUS), or null (YEARLY: generated per year) */
      next: z.string().nullable()
    }),
    updatedAt: wire.dateTime()
  })
);

const YearRef = z.object({ id: wire.id(), yearName: z.string() });

/* POST /roll-number-assignments (dryRun: a preview with the new order) */
export const RollNumberAssignment = named(
  "RollNumberAssignment",
  z.object({
    rule: z.enum(ROLL_NUMBER_ORDERS),
    academicYear: YearRef,
    /* RESULT_RANK only: the year whose results rank the students (null: none before) */
    previousAcademicYear: YearRef.nullable().optional(),
    dryRun: z.boolean(),
    totals: z.object({ sections: z.number().int(), students: z.number().int(), changed: z.number().int() }),
    sections: z.array(
      z.object({
        sectionId: wire.id(),
        /* "Class 6-A" */
        sectionName: z.string(),
        classId: wire.id(),
        students: z.number().int(),
        changed: z.number().int(),
        /* RESULT_RANK only */
        ranked: z.number().int().optional(),
        unranked: z.number().int().optional(),
        left: z.number().int(),
        nextRollNumber: z.string(),
        /* In a preview only */
        order: z
          .array(
            z.object({
              enrollmentId: wire.id(),
              studentId: wire.id(),
              name: z.string(),
              admissionNumber: z.string(),
              currentRollNumber: z.string(),
              rollNumber: z.string(),
              /* RESULT_RANK only; null when the student has no ranked result */
              previousResult: z
                .object({ percentage: z.number(), result: z.string(), source: z.string().nullable() })
                .nullable()
                .optional()
            })
          )
          .optional()
      })
    )
  })
);

export const enrollmentResponses = {
  one: Enrollment,
  many: z.array(EnrollmentRow),
  promoted: Promotion,
  sectionPromoted: SectionPromotion,
  promotions: z.array(PromotionBatch),
  undone: PromotionUndone,
  policy: EnrollmentPolicy,
  rollNumbers: RollNumberAssignment
};
