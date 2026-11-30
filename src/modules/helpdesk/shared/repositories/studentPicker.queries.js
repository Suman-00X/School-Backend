import { sql } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";

/* Students enrolled (ACTIVE) this academic year, for staff raising a ticket about one.
   sectionIds: only these sections (a teacher's); null = every section. */
export const studentPickerQueries = {
  find: async (tenantId, { q, studentId, sectionIds, limit }) => {
    if (sectionIds && !sectionIds.length) return [];
    const words = (q ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .map(word => `%${word.replace(/[\\%_]/g, char => `\\${char}`)}%`);
    const { rows } = await db.execute(sql`
      SELECT s.id, s.admission_number AS "admissionNumber", u.first_name AS "firstName", u.last_name AS "lastName",
             c.class_name AS "className", sec.section_name AS "sectionName"
      FROM student_enrollments e
      JOIN academic_years y ON y.id = e.academic_year_id AND y.is_current AND y.is_active
      JOIN students s ON s.id = e.student_id AND s.is_active
      JOIN users u ON u.id = s.user_id
      JOIN sections sec ON sec.id = e.section_id
      JOIN classes c ON c.id = sec.class_id
      WHERE e.tenant_id = ${tenantId} AND e.is_active AND e.status = 'ACTIVE'
        ${studentId ? sql`AND s.id = ${studentId}` : sql``}
        ${
          sectionIds
            ? sql`AND e.section_id IN (${sql.join(
                sectionIds.map(id => sql`${id}`),
                sql`, `
              )})`
            : sql``
        }
        ${sql.join(
          words.map(
            pattern =>
              sql`AND (u.first_name ILIKE ${pattern} OR u.last_name ILIKE ${pattern} OR s.admission_number ILIKE ${pattern})`
          ),
          sql` `
        )}
      ORDER BY u.first_name, u.last_name
      LIMIT ${limit}`);
    return rows;
  }
};
