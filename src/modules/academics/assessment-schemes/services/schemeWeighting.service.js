/* Weighting rules of a scheme (pure): weighted subjects, co-scholastic grades, CGPA, bucket entries
   and the scheme's view */
import { roundTo } from "../../shared/utils/rounding.util.js";

/* Weighted results of an assessment scheme (Term 1 40% + Term 2 60%).

   Per subject: each exam's percentage, weighted; exams where the paper was excluded
   (exempt, or a medical absence the policy excludes) drop out and the other weights
   are rescaled. An absence counted as zero contributes 0%. Pass marks are weighted
   the same way. A bucket of teachers' own assessments is one more weighted part of each
   subject: the student's average over its items (see assessments). A subject with no
   marked items in a bucket leaves the bucket out (weights rescaled), and so does a student
   exempt from every item. The weighted subjects (out of 100) then go through the same policy
   engine: pass criteria, grace, best-of-N, compartment, grades, GPA and ranks.
   CGPA is the credit-weighted mean of every exam's subject grade points. */

const sum = values => values.reduce((total, value) => total + value, 0);
const marks2 = value => Math.round(value * 100) / 100;

/* Per-exam evaluation only needs subject lines: no grace, every subject */
export const perExamPolicy = policy => ({ ...policy, graceMaxPerSubject: 0, graceMaxTotal: 0, bestOfSubjects: null });

const isExcluded = line => line.counted === false && (line.status === "EXEMPT" || line.status === "ABSENT");
const rawPercent = line => (line.status === "ABSENT" ? 0 : (line.marksObtained / line.maxMarks) * 100);

/* One weighted subject for one student -> a synthetic paper (out of 100) and the per-exam breakdown */
export const weightedSubject = (subject, entries, policy) => {
  const exams = entries.map(({ exam, weight, line }) => ({
    examId: exam.id,
    examName: exam.examName,
    ...(exam.kind && { kind: exam.kind }),
    weight,
    status: line.status,
    percentage: line.status === "NOT_RECORDED" || isExcluded(line) ? null : line.percentage,
    grade: line.grade ?? null
  }));
  const paper = { id: `weighted:${subject.id}`, displayCode: subject.subjectCode, gradingType: "MARKS", maxMarks: 100 };

  if (entries.some(({ line }) => line.status === "NOT_RECORDED"))
    return { paper: { ...paper, passMarks: null, mark: null }, exams };
  const included = entries.filter(({ line }) => !isExcluded(line));
  if (!included.length) {
    return {
      paper: {
        ...paper,
        passMarks: null,
        mark: { isAbsent: true, absenceReason: entries[0].line.absenceReason ?? "EXEMPT" }
      },
      exams
    };
  }
  const weights = sum(included.map(e => e.weight));
  const weighted = sum(included.map(e => e.weight * rawPercent(e.line))) / weights;
  const withPass = included.filter(e => e.line.passMarks !== null && e.line.passMarks !== undefined);
  const passMarks =
    policy.usePaperPassMarks && withPass.length
      ? marks2(
          sum(withPass.map(e => (e.weight * e.line.passMarks * 100) / e.line.maxMarks)) /
            sum(withPass.map(e => e.weight))
        )
      : null;
  return { paper: { ...paper, passMarks, mark: { marksObtained: marks2(weighted), isAbsent: false } }, exams };
};

/* Co-scholastic subjects carry the latest exam's grade (grades are not averaged) */
export const latestCoScholastic = (subject, entries) => {
  const recorded = entries.filter(({ line }) => line.status !== "NOT_RECORDED");
  const latest = recorded.at(-1) ?? entries.at(-1);
  const paper = { id: `latest:${subject.id}`, displayCode: subject.subjectCode, gradingType: "GRADE", maxMarks: null };
  if (!latest || latest.line.status === "NOT_RECORDED") return { ...paper, mark: null };
  if (latest.line.status === "ABSENT" || latest.line.status === "EXEMPT") {
    return { ...paper, mark: { isAbsent: true, absenceReason: latest.line.status === "EXEMPT" ? "EXEMPT" : "ABSENT" } };
  }
  return { ...paper, mark: { grade: latest.line.grade, gradeIsManual: true, remarks: latest.line.teacherRemarks } };
};

export const cgpaOf = (policy, perExam) => {
  if (policy.gradingMode !== "GPA") return null;
  const lines = perExam
    .flatMap(result => result.subjects)
    .filter(l => l.counted && l.gradePoint !== null && l.gradePoint !== undefined);
  const credits = sum(lines.map(l => l.credits));
  return credits
    ? roundTo(sum(lines.map(l => l.credits * l.gradePoint)) / credits, policy.gpaDecimals, policy.roundingMode)
    : null;
};

/* A bucket stands in the breakdown as one more column next to the exams */
const bucketKey = bucket => `bucket:${bucket.id}`;

export const schemeView = scheme => ({
  id: scheme.id,
  name: scheme.name,
  resultsPublishedAt: scheme.resultsPublishedAt,
  exams: [
    ...scheme.exams.map(e => ({ examId: e.examId, examName: e.exam.examName, weight: e.weight })),
    ...(scheme.buckets ?? []).map(b => ({ examId: bucketKey(b), examName: b.name, weight: b.weight, kind: "BUCKET" }))
  ]
});

/* A student's bucket average as a subject line (out of 100); undefined when the bucket has no items */
export const bucketEntry = (bucket, score) => {
  if (score === undefined) return null;
  const exam = { id: bucketKey(bucket), examName: bucket.name, kind: "BUCKET" };
  const line =
    score === null
      ? { status: "EXEMPT", counted: false, percentage: null, absenceReason: "EXEMPT", category: "SCHOLASTIC" }
      : {
          status: "PRESENT",
          counted: true,
          percentage: score,
          marksObtained: score,
          maxMarks: 100,
          passMarks: null,
          grade: null,
          category: "SCHOLASTIC"
        };
  return { exam, weight: bucket.weight, line };
};
