/* Enrollment reads beyond the repository: enrolled in a year, transfer certificates in force, open
   leaves of a promotion, data that undoing a promotion would orphan */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";
import { certificates } from "../../certificates/models/certificate.schema.js";
import { promotionBatches, studentEnrollments as enrollments } from "../models/enrollment.schema.js";
import { enrollmentRepository } from "./enrollment.repository.js";

export const isEnrolledInYear = (ctx, academicYearId, studentId, options) =>
  enrollmentRepository.exists(
    ctx.tenantId,
    [eq(enrollments.academicYearId, academicYearId), eq(enrollments.studentId, studentId)],
    options
  );

/* Transfer certificates in force (issued, not cancelled) of some students: Map studentId ->
   serial number. Read from the table itself, as certificates build on enrollments. */
export const transfersInForce = async (ctx, studentIds, { dbc = db } = {}) => {
  if (!studentIds.length) return new Map();
  const rows = await dbc
    .select({ studentId: certificates.studentId, serialNumber: certificates.serialNumber })
    .from(certificates)
    .where(
      and(
        eq(certificates.tenantId, ctx.tenantId),
        eq(certificates.isActive, true),
        eq(certificates.type, "TRANSFER"),
        eq(certificates.status, "ISSUED"),
        inArray(certificates.studentId, studentIds)
      )
    );
  return new Map(rows.map(row => [row.studentId, row.serialNumber]));
};

/* An open (deferred) LEAVE of an earlier promotion for this enrollment */
export const isLeavingByBatch = async (ctx, enrollmentId, { dbc }) => {
  const [row] = await dbc
    .select({ id: promotionBatches.id })
    .from(promotionBatches)
    .where(
      and(
        eq(promotionBatches.tenantId, ctx.tenantId),
        eq(promotionBatches.isActive, true),
        isNull(promotionBatches.undoneAt),
        isNull(promotionBatches.sourcesClosedAt),
        sql`${promotionBatches.items} @> ${JSON.stringify([{ sourceEnrollmentId: enrollmentId, action: "LEAVE" }])}::jsonb`
      )
    )
    .limit(1);
  return Boolean(row);
};

/* What students already have in a year that undoing their enrollment would orphan, in words
   (["they have attendance", "marks", "invoices"], those present) */
export const usedInYear = async (ctx, academicYearId, studentIds) => {
  if (!studentIds.length) return [];
  const ids = sql.join(
    studentIds.map(id => sql`${id}`),
    sql`, `
  );
  const inYear = table =>
    sql`EXISTS (SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id = ${ctx.tenantId} AND is_active
      AND academic_year_id = ${academicYearId} AND student_id IN (${ids}))`;
  const { rows } = await db.execute(
    sql`SELECT ${inYear("attendance_records")} AS attendance, ${inYear("marks")} AS marks, ${inYear("invoices")} AS invoices`
  );
  const [found] = rows;
  return [found.attendance && "they have attendance", found.marks && "marks", found.invoices && "invoices"].filter(
    Boolean
  );
};
