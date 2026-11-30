import { sql } from "drizzle-orm";
import { decryptField, encryptField, isEncrypted } from "../../../../common/crypto/fieldEncryption.js";
import { db, transaction } from "../../../../common/database/postgres.js";
import { identifierDigest } from "../../../users/students/index.js";

/* AUD-065: encrypts, in the current school's database, the high-risk values written before
   field encryption covered them: students' PEN, APAAR id (with their digests), category and
   religion; parents' annual income (moved to annual_income_encrypted); transport drivers'
   licence numbers. Idempotent (encrypted values are skipped); batches of 200 rows, one
   transaction each. -> counts per table (dryRun: how many rows are still plain). */

const BATCH = 200;
const plainOrNull = value =>
  value === null || value === undefined || isEncrypted(value) ? value : encryptField(value);

export const encryptExistingFields = async (tenantId, { dryRun = false } = {}) => {
  const pendingStudents = sql`
    tenant_id = ${tenantId} AND (
      (pen IS NOT NULL AND (pen NOT LIKE 'enc:%' OR pen_digest IS NULL)) OR
      (apaar_id IS NOT NULL AND (apaar_id NOT LIKE 'enc:%' OR apaar_id_digest IS NULL)) OR
      (category IS NOT NULL AND category NOT LIKE 'enc:%') OR
      (religion IS NOT NULL AND religion NOT LIKE 'enc:%'))`;
  const pendingParents = sql`tenant_id = ${tenantId} AND annual_income IS NOT NULL`;
  const pendingVehicles = sql`tenant_id = ${tenantId} AND driver_license_number IS NOT NULL AND driver_license_number NOT LIKE 'enc:%'`;
  const count = async (table, where) =>
    Number((await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE ${where}`)).rows[0].n);

  if (dryRun) {
    return {
      students: await count("students", pendingStudents),
      parents: await count("parents", pendingParents),
      transportVehicles: await count("transport_vehicles", pendingVehicles)
    };
  }

  const done = { students: 0, parents: 0, transportVehicles: 0 };
  for (;;) {
    const rows = (
      await db.execute(
        sql`SELECT id, pen, apaar_id AS "apaarId", category, religion FROM students WHERE ${pendingStudents} LIMIT ${BATCH}`
      )
    ).rows;
    if (!rows.length) break;
    await transaction(async tx => {
      for (const row of rows) {
        /* The digest is of the plain id (an already-encrypted value without a digest cannot be
           digested here: it is decrypted first) */
        const pen = row.pen === null ? null : decryptField(row.pen);
        const apaarId = row.apaarId === null ? null : decryptField(row.apaarId);
        await tx.execute(sql`
          UPDATE students SET pen = ${plainOrNull(pen)}, pen_digest = ${identifierDigest("pen", pen)},
                 apaar_id = ${plainOrNull(apaarId)}, apaar_id_digest = ${identifierDigest("apaarId", apaarId)},
                 category = ${plainOrNull(row.category)}, religion = ${plainOrNull(row.religion)}
          WHERE id = ${row.id}`);
      }
    });
    done.students += rows.length;
  }
  for (;;) {
    const rows = (
      await db.execute(
        sql`SELECT id, annual_income::text AS income, annual_income_encrypted AS encrypted FROM parents
            WHERE ${pendingParents} LIMIT ${BATCH}`
      )
    ).rows;
    if (!rows.length) break;
    await transaction(async tx => {
      for (const row of rows) {
        await tx.execute(sql`
          UPDATE parents SET annual_income = NULL,
                 annual_income_encrypted = ${row.encrypted ?? encryptField(Number(row.income).toFixed(2))}
          WHERE id = ${row.id}`);
      }
    });
    done.parents += rows.length;
  }
  for (;;) {
    const rows = (
      await db.execute(
        sql`SELECT id, driver_license_number AS licence FROM transport_vehicles WHERE ${pendingVehicles} LIMIT ${BATCH}`
      )
    ).rows;
    if (!rows.length) break;
    await transaction(async tx => {
      for (const row of rows)
        await tx.execute(
          sql`UPDATE transport_vehicles SET driver_license_number = ${encryptField(row.licence)} WHERE id = ${row.id}`
        );
    });
    done.transportVehicles += rows.length;
  }
  return done;
};
