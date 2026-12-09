/* Data migration 0003 (AR-W3M-1, AUD-143): a student's social category and religion saved as
   free text before the coded lists become the list's code, mapped by the government export's
   own pattern tables, so the file, the profile and certificates agree. Values that match no
   pattern are left as they are and listed for the office to pick by hand. */
import { and, asc, eq, gt, isNotNull, or } from "drizzle-orm";
import { db } from "../../src/common/database/postgres.js";
import {
  MINORITY_GROUP,
  SOCIAL_CATEGORY,
  UDISE_MINORITY_GROUP,
  UDISE_SOCIAL_CATEGORY
} from "../../src/modules/reports/government-exports/constants/governmentExport.constants.js";
import { letters } from "../../src/modules/reports/government-exports/utils/governmentExportFields.util.js";
import { RELIGIONS, SOCIAL_CATEGORIES } from "../../src/modules/users/shared/constants/user.constants.js";
import { openStudent, sealStudent } from "../../src/modules/users/shared/utils/sensitiveFields.util.js";
import { students } from "../../src/database.schema.js";

export const BATCH_SIZE = 500;

/* UDISE+ number -> our code (7, "not applicable", is HINDU or OTHER: decided by name below) */
const codeByNumber = table =>
  Object.fromEntries(
    Object.entries(table)
      .filter(([, number]) => number !== 7)
      .map(([code, number]) => [number, code])
  );
const CATEGORY_BY_NUMBER = codeByNumber(UDISE_SOCIAL_CATEGORY);
const RELIGION_BY_NUMBER = codeByNumber(UDISE_MINORITY_GROUP);

/* The code or its label in any case, as the profile now takes them ("obc", " Hindu ") */
const byName = labels =>
  new Map(
    Object.entries(labels).flatMap(([code, label]) => [
      [letters(code), code],
      [letters(label), code]
    ])
  );
const CATEGORY_NAMES = byName(SOCIAL_CATEGORIES);
const RELIGION_NAMES = byName(RELIGIONS);

const byPattern = (table, text) => table.find(entry => entry.match.test(letters(text)))?.code;

/* Free text -> code, or null when nothing matches. A code already stored maps to itself. */
export const categoryCodeOf = text => {
  if (typeof text !== "string" || !text.trim()) return null;
  return CATEGORY_NAMES.get(letters(text)) ?? CATEGORY_BY_NUMBER[byPattern(SOCIAL_CATEGORY, text)] ?? null;
};
export const religionCodeOf = text => {
  if (typeof text !== "string" || !text.trim()) return null;
  const name = RELIGION_NAMES.get(letters(text));
  if (name) return name;
  const minority = RELIGION_BY_NUMBER[byPattern(MINORITY_GROUP, text)];
  if (minority) return minority;
  return /^HINDU/.test(letters(text)) ? "HINDU" : null;
};

const FIELDS = [
  ["category", categoryCodeOf, SOCIAL_CATEGORIES],
  ["religion", religionCodeOf, RELIGIONS]
];

/* The current school (inside runInTenant): every student with a category or religion, in
   batches of BATCH_SIZE by id. A value is written only if the row still holds the value read
   (compared as stored), so an edit made meanwhile is never overwritten.
   -> { scanned, recoded: { category, religion }, unchanged, unmatched: [{ admissionNumber, field, value }] } */
export const recodeStudents = async ({ dryRun = false, batchSize = BATCH_SIZE } = {}) => {
  const result = { scanned: 0, recoded: { category: 0, religion: 0 }, unchanged: 0, skippedChanged: 0, unmatched: [] };
  let after = null;
  for (;;) {
    const batch = await db
      .select({
        id: students.id,
        admissionNumber: students.admissionNumber,
        category: students.category,
        religion: students.religion
      })
      .from(students)
      .where(
        and(or(isNotNull(students.category), isNotNull(students.religion)), after ? gt(students.id, after) : undefined)
      )
      .orderBy(asc(students.id))
      .limit(batchSize);
    if (!batch.length) break;
    after = batch.at(-1).id;
    result.scanned += batch.length;
    for (const stored of batch) {
      const plain = openStudent({ category: stored.category, religion: stored.religion });
      const changes = {};
      for (const [field, codeOf, labels] of FIELDS) {
        const value = plain[field];
        if (value === null || value === undefined || Object.hasOwn(labels, value)) continue;
        const code = codeOf(value);
        if (code) changes[field] = code;
        else result.unmatched.push({ admissionNumber: stored.admissionNumber, field, value });
      }
      if (!Object.keys(changes).length) {
        result.unchanged += 1;
        continue;
      }
      if (!dryRun) {
        const written = await db
          .update(students)
          .set({ ...sealStudent(changes), updatedAt: new Date() })
          .where(
            and(eq(students.id, stored.id), ...Object.keys(changes).map(field => eq(students[field], stored[field])))
          )
          .returning({ id: students.id });
        if (!written.length) {
          result.skippedChanged += 1;
          continue;
        }
      }
      for (const field of Object.keys(changes)) result.recoded[field] += 1;
    }
  }
  return result;
};
