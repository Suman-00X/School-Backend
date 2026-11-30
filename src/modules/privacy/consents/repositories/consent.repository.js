import { sql } from "drizzle-orm";
import { createRepository } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { consentRecords } from "../models/consent.schema.js";

const base = createRepository({ table: consentRecords, queryKey: "consentRecords" });
const list = ids =>
  sql.join(
    ids.map(id => sql`${id}`),
    sql`, `
  );

export const consentRepository = {
  ...base,

  /* The latest record of each purpose for these students, plus the legacy APAAR date */
  latest: async (tenantId, studentIds, { dbc = db } = {}) => {
    if (!studentIds.length) return [];
    return (
      await dbc.execute(sql`
        SELECT DISTINCT ON (c.student_id, c.purpose)
               c.student_id AS "studentId", c.purpose, c.status, c.channel, c.given_by_parent_id AS "givenByParentId",
               c.notice_version AS "noticeVersion", c.recorded_by AS "recordedBy", c.created_at AS "at"
        FROM consent_records c
        WHERE c.tenant_id = ${tenantId} AND c.is_active AND c.student_id IN (${list(studentIds)})
        ORDER BY c.student_id, c.purpose, c.created_at DESC, c.id DESC`)
    ).rows;
  },

  legacyApaarDates: async (tenantId, studentIds, { dbc = db } = {}) => {
    if (!studentIds.length) return [];
    return (
      await dbc.execute(sql`
        SELECT id AS "studentId", apaar_consent_on::text AS "apaarConsentOn" FROM students
        WHERE tenant_id = ${tenantId} AND id IN (${list(studentIds)}) AND apaar_consent_on IS NOT NULL`)
    ).rows;
  },

  /* The old APAAR consent date follows the record (kept for compatibility) */
  setApaarDate: (studentId, date, dbc) =>
    dbc.execute(sql`UPDATE students SET apaar_consent_on = ${date}, updated_at = now() WHERE id = ${studentId}`),

  /* Students for the status overview: current enrolments of a section, or every active student */
  students: async (tenantId, { sectionId, page, limit }) => {
    const where = sectionId
      ? sql`AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = s.id AND e.is_active
                          AND e.status = 'ACTIVE' AND e.section_id = ${sectionId})`
      : sql``;
    const [{ total }] = (
      await db.execute(
        sql`SELECT count(*)::int AS total FROM students s WHERE s.tenant_id = ${tenantId} AND s.is_active ${where}`
      )
    ).rows;
    const rows = (
      await db.execute(sql`
        SELECT s.id, s.student_code AS "studentCode", s.admission_number AS "admissionNumber",
               u.first_name AS "firstName", u.last_name AS "lastName"
        FROM students s JOIN users u ON u.id = s.user_id
        WHERE s.tenant_id = ${tenantId} AND s.is_active ${where}
        ORDER BY u.first_name, u.last_name, s.student_code
        LIMIT ${limit} OFFSET ${(page - 1) * limit}`)
    ).rows;
    return { rows, total };
  }
};
