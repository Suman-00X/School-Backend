/* Enrollment rules: leaving announcements, roll-number checks, section seats (capacity), admission
   ages, promotion timing and views */
import { eq } from "drizzle-orm";
import { publish } from "../../../../common/events/events.js";
import { hasPermission } from "../../../../common/auth/grants.js";
import { AppError, ERROR_CODES, forbidden } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { sectionService } from "../../sections/index.js";
import { CLASS_LEVELS } from "../../shared/constants/academic.constants.js";
import { nextRollNumber } from "../../shared/utils/codes.util.js";
import { studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { ENROLLMENT_PERMISSIONS } from "../permissions/enrollment.permissions.js";
import { enrollmentRepository } from "../repositories/enrollment.repository.js";

/* A student left the school (not a promotion): other modules release what they hold
   (transport seat, hostel bed). Payload: { tenantId, studentId, academicYearId, enrollmentId } */
export const STUDENT_LEFT = "academics.enrollment.left";

export const announceLeaving = (ctx, enrollment) =>
  publish(STUDENT_LEFT, {
    tenantId: ctx.tenantId,
    studentId: enrollment.studentId,
    academicYearId: enrollment.academicYearId,
    enrollmentId: enrollment.id
  });

export const sectionLabel = section => `${section.class?.className}-${section.sectionName}`;

/* 409 when a row of the section already holds the roll number (students who left and removed
   rows keep theirs: the numbers are unique across all of them). Names the section and, unless
   the row was removed, the student, with the field for forms. */
export const assertRollNumberFree = async (ctx, section, rollNumber, { dbc, exceptId } = {}) => {
  const holder = await enrollmentRepository.findRollNumberHolder(ctx.tenantId, section.id, rollNumber, {
    dbc,
    exceptId
  });
  if (!holder) return;
  const where = `already used in ${sectionLabel(section)}`;
  const by = holder.isActive ? `, by ${[holder.firstName, holder.lastName].filter(Boolean).join(" ")}` : "";
  throw new AppError(409, ERROR_CODES.CONFLICT, `Roll number ${rollNumber} is ${where}${by}`, [
    { location: "body", field: "rollNumber", message: `is ${where}${by}` }
  ]);
};

/* The next number of the section's series that no row holds yet (a number typed in by hand
   may be ahead of the series) */
export const freeRollNumber = async (ctx, placement, { dbc }) => {
  for (;;) {
    const candidate = await nextRollNumber(ctx.tenantId, placement, { dbc });
    if (!(await enrollmentRepository.findRollNumberHolder(ctx.tenantId, placement.section.id, candidate, { dbc })))
      return candidate;
  }
};

/* AUD-053: a section holds at most `capacity` students (ACTIVE enrollments). Counted under the
   section's row lock, so concurrent admissions cannot both take its last seat. Someone with
   academics.enrollments.overrideCapacity (ADMIN) may place a student over capacity with a
   reason, which is recorded on the enrollment. -> the override columns to store ({} when within
   capacity). Must run in a transaction (dbc). */
export const takeSeat = async (ctx, sectionId, { dbc, overrideReason }) => {
  const section = await sectionService.lockForEnrollment(ctx, sectionId, { dbc });
  if (!section || section.capacity === null || section.capacity === undefined) return {};
  const taken = await enrollmentRepository.count(
    ctx.tenantId,
    [eq(enrollments.sectionId, sectionId), eq(enrollments.status, "ACTIVE")],
    { dbc }
  );
  if (taken < section.capacity) return {};
  const label = sectionLabel((await sectionService.findById(ctx, sectionId)) ?? section);
  if (!overrideReason) {
    throw new AppError(
      409,
      ERROR_CODES.CONFLICT,
      `${label} is full (${taken} of ${section.capacity} seats taken). Choose another section, raise its capacity, or an administrator can place the student over capacity with a reason.`,
      [
        {
          location: "body",
          field: "capacityOverrideReason",
          message: `is required to place a student in ${label} over its capacity of ${section.capacity}`,
          section: { id: section.id, name: label, capacity: section.capacity, enrolled: taken }
        }
      ]
    );
  }
  if (!(await hasPermission(ctx, ENROLLMENT_PERMISSIONS.overrideCapacity))) {
    throw forbidden(
      `${label} is full (${taken} of ${section.capacity}): only an administrator can place a student over its capacity`
    );
  }
  return {
    capacityOverrideReason: overrideReason,
    capacityOverriddenBy: ctx.userId ?? null,
    capacityOverriddenAt: new Date()
  };
};

/* AUD-059: the usual age of a class level at the start of the year (Nursery 3, LKG 4, UKG 5,
   Class n: n + 5) */
export const USUAL_AGE = Object.fromEntries(CLASS_LEVELS.map(({ level, classOrder }) => [level, classOrder + 2]));
export const MIN_STUDENT_AGE = 2;

/* Whole years from dob to `on` ("YYYY-MM-DD" strings) */
export const ageOn = (dob, on) => {
  const [y1, m1, d1] = dob.split("-").map(Number);
  const [y2, m2, d2] = on.split("-").map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
};

/* AUD-061: a promotion before the source year has ended is confirmed (confirmEarly) and
   deferred: the old enrollments stay ACTIVE until the target year becomes current, unless it
   already is. The refusal states the effect. -> { early, deferred } */
export const promotionTiming = async (ctx, { fromYear, toYear, what, where, confirmEarly }) => {
  const today = await tenantToday(ctx.tenantId);
  const early = today <= fromYear.endDate;
  const deferred = early && !toYear.isCurrent;
  if (early && !confirmEarly) {
    throw new AppError(
      422,
      ERROR_CODES.UNPROCESSABLE_ENTITY,
      `${fromYear.yearName} runs until ${fromYear.endDate}. ${what} enrols the students in ${toYear.yearName}${
        deferred
          ? ` and keeps them in ${where} (registers, marks, fees) until ${toYear.yearName} becomes the current year`
          : ` and closes their ${fromYear.yearName} enrollments at once`
      }; it can be undone. Send confirmEarly: true to go ahead.`,
      [{ location: "body", field: "confirmEarly", message: "is required before the year ends", deferred }]
    );
  }
  return { early, deferred };
};

/* A batch as the API shows it */
export const batchView = batch => ({
  id: batch.id,
  fromAcademicYearId: batch.fromAcademicYearId,
  toAcademicYearId: batch.toAcademicYearId,
  fromSectionId: batch.fromSectionId,
  toSectionId: batch.toSectionId,
  deferred: batch.deferred,
  sourcesClosedAt: batch.sourcesClosedAt,
  createdAt: batch.createdAt,
  createdBy: batch.createdBy,
  undoneAt: batch.undoneAt ?? null,
  counts: {
    promoted: batch.items.filter(item => item.action === "PROMOTE").length,
    repeated: batch.items.filter(item => item.action === "REPEAT").length,
    left: batch.items.filter(item => item.action === "LEAVE").length
  },
  items: batch.items
});

export const transferReason = serialNumber =>
  `A transfer certificate is in force (${serialNumber}): mark the student as left, or cancel the TC first`;
