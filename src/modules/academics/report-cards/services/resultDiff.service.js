/* What differs between two report card bodies (a published snapshot and the live card, or two
   published versions), field by field and subject by subject (pure) */

/* Everything a report card shows (B9: the section's figures too, so "Changes since publishing"
   agrees with the versions' changed count, which compares whole cards) */
const FIELDS = [
  "result",
  "percentage",
  "grade",
  "gpa",
  "cgpa",
  "totalObtained",
  "totalMax",
  "graceTotal",
  "rank",
  "sectionRanked",
  "classRank",
  "classRanked",
  "sectionSize",
  "classSize",
  "sectionAverage"
];
const LINE_FIELDS = [
  "status",
  "maxMarks",
  "marksObtained",
  "graceMarks",
  "percentage",
  "grade",
  "gradePoint",
  "passed",
  "counted",
  "remark",
  "teacherRemarks"
];
/* Figures about the whole section or class: a change there alone leaves the student's own result as it was */
export const SECTION_FIELDS = new Set(["sectionAverage", "sectionSize", "classSize", "sectionRanked", "classRanked"]);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/* What changed between a published report card and the live one */
export const diffReports = (published, live) => {
  const changes = [];
  for (const field of FIELDS) {
    if (!same(published?.[field], live?.[field]))
      changes.push({ field, published: published?.[field] ?? null, live: live?.[field] ?? null });
  }
  const linesOf = report => [...(report?.subjects ?? []), ...(report?.coScholastic ?? [])];
  const before = new Map(linesOf(published).map(line => [line.subject.id, line]));
  const after = new Map(linesOf(live).map(line => [line.subject.id, line]));
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id);
    const b = after.get(id);
    const code = (a ?? b).subject.subjectCode;
    for (const field of LINE_FIELDS) {
      if (!same(a?.[field], b?.[field])) {
        changes.push({ field: `${code}.${field}`, published: a?.[field] ?? null, live: b?.[field] ?? null });
      }
    }
  }
  return changes;
};
