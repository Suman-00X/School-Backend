/* Building a scheme's weighted result sheets: the scheme's policy, each section's sheet, the data read
   for all sections at once, and a student's report body */
import { assessmentService } from "../../assessments/index.js";
import { policyView, resultEngine, resultPolicyService } from "../../result-policies/index.js";
import {
  policyContext,
  rankAcrossClasses,
  rankedIn,
  reportCardService,
  sheetData,
  subjectGroups
} from "../../report-cards/index.js";
import {
  bucketEntry,
  cgpaOf,
  latestCoScholastic,
  perExamPolicy,
  schemeView,
  weightedSubject
} from "./schemeWeighting.service.js";

/* The scheme's policy: its own, else the class's, the school default or the built-in rules */
const resolvePolicy = async (ctx, scheme, classId) => {
  if (scheme.policyId) {
    const policy = await resultPolicyService.configById(ctx, scheme.policyId);
    if (policy) return { policy, source: "SCHEME" };
  }
  return resultPolicyService.resolve(ctx, { examId: null, classId });
};

/* One section's weighted sheet. data: schemeData() of the sections being built */
const buildSheet = async (ctx, scheme, section, perExamPapers, override, data) => {
  const context = await policyContext(ctx, {
    classId: section.classId,
    gradeScaleId: null,
    override: override ?? (await resolvePolicy(ctx, scheme, section.classId))
  });
  const { policy, scale, coScale } = context;
  const examPolicy = perExamPolicy(policy);
  const exams = perExamPapers.map(entry => ({ ...entry, groups: subjectGroups(entry.papers) }));
  const buckets = scheme.buckets ?? [];
  const scoreOf = data.scoresOf(section.id);

  const students = data.rosterOf(section.id).map(enrollment => {
    const perExam = exams.map(({ exam, weight, groups }) => ({
      exam,
      weight,
      result: resultEngine.evaluateStudent({
        policy: examPolicy,
        scale,
        coScale,
        subjects: groups.map(group => ({
          subject: group.subject,
          papers: group.papers.map(p => ({ ...p, mark: data.markOf(enrollment.studentId, p.id) }))
        }))
      })
    }));

    /* Subjects in order of first appearance across the scheme's exams */
    const subjects = new Map();
    for (const { exam, weight, result } of perExam) {
      for (const line of [...result.subjects, ...result.coScholastic]) {
        if (!subjects.has(line.subject.id)) subjects.set(line.subject.id, { subject: line.subject, entries: [] });
        subjects.get(line.subject.id).entries.push({ exam, weight, line });
      }
    }
    /* Buckets join the scholastic subjects the exams have */
    for (const { subject, entries } of subjects.values()) {
      if (entries.every(e => e.line.category === "CO_SCHOLASTIC")) continue;
      for (const bucket of buckets) {
        const entry = bucketEntry(bucket, scoreOf(bucket.id, subject.id, enrollment.studentId));
        if (entry) entries.push(entry);
      }
    }

    const breakdown = new Map();
    const groups = [...subjects.values()].map(({ subject, entries }) => {
      if (entries.every(e => e.line.category === "CO_SCHOLASTIC")) {
        return { subject, papers: [latestCoScholastic(subject, entries)] };
      }
      const { paper, exams: perExamLines } = weightedSubject(subject, entries, policy);
      breakdown.set(subject.id, perExamLines);
      return { subject, papers: [paper] };
    });

    const result = resultEngine.evaluateStudent({ policy, scale, coScale, subjects: groups });
    return {
      studentId: enrollment.studentId,
      rollNumber: enrollment.rollNumber,
      firstName: enrollment.student?.user?.firstName,
      lastName: enrollment.student?.user?.lastName,
      admissionNumber: enrollment.student?.admissionNumber,
      studentCode: enrollment.student?.studentCode,
      enrollmentStatus: enrollment.status,
      ...result,
      subjects: result.subjects.map(({ paperId: _paperId, ...line }) => ({
        ...line,
        exams: breakdown.get(line.subject.id)
      })),
      coScholastic: result.coScholastic.map(({ paperId: _paperId, ...line }) => line),
      cgpa: cgpaOf(
        policy,
        perExam.map(e => e.result)
      ),
      rank: null,
      classRank: null
    };
  });

  const display = resultEngine.displayOf(policy);
  if (display.sectionRank) resultEngine.assignRanks(policy, students, "rank");
  return {
    scheme: schemeView(scheme),
    section: { id: section.id, name: reportCardService.sectionLabel(section), classId: section.classId },
    policy: { ...policyView(policy), source: context.source, assignmentId: context.assignmentId ?? null },
    gradeScale: scale ? { id: scale.id, name: scale.name } : null,
    display,
    students,
    classSize: null,
    statistics: resultEngine.statisticsOf(policy, students)
  };
};

/* Every section that sits any of the scheme's exams, with each exam's papers for it */
const schemeSections = async (ctx, scheme) => {
  const exams = await Promise.all(
    scheme.exams.map(async entry => ({
      exam: await reportCardService.loadExam(ctx, entry.examId),
      weight: entry.weight
    }))
  );
  const sections = new Map();
  for (const { exam } of exams) {
    for (const { section, papers } of await reportCardService.examSections(ctx, exam)) {
      if (!sections.has(section.id))
        sections.set(section.id, { section, exams: exams.map(e => ({ ...e, papers: [] })) });
      sections.get(section.id).exams.find(e => e.exam.id === exam.id).papers = papers;
    }
  }
  return [...sections.values()].map(entry => ({ ...entry, exams: entry.exams.filter(e => e.papers.length) }));
};

/* Rosters, marks and bucket scores of the sections, read together (AUD-020) */
const schemeData = async (ctx, scheme, sections) => {
  const [{ rosterOf, markOf }, scores] = await Promise.all([
    sheetData(
      ctx,
      sections.map(({ section, exams }) => ({ section, papers: exams.flatMap(e => e.papers) }))
    ),
    assessmentService.sectionsScores(
      ctx,
      sections.map(({ section }) => section.id),
      (scheme.buckets ?? []).map(b => b.id)
    )
  ]);
  return { rosterOf, markOf, scoresOf: sectionId => scores.get(sectionId) };
};

/* The sheets of every section of the scheme, or only of one class (classId: the sections a
   class rank compares, enough for one section's or one student's sheet) */
export const allSheets = async (ctx, scheme, override, { classId } = {}) => {
  const sections = (await schemeSections(ctx, scheme)).filter(entry => !classId || entry.section.classId === classId);
  if (!sections.length) return [];
  const data = await schemeData(ctx, scheme, sections);
  const sheets = await Promise.all(
    sections.map(({ section, exams }) => buildSheet(ctx, scheme, section, exams, override, data))
  );
  return rankAcrossClasses(sheets);
};

/* A student's report body (live, or frozen into a snapshot) */
export const schemeReport = (sheet, row) => ({
  kind: "SCHEME",
  scheme: sheet.scheme,
  policy: sheet.policy,
  gradeScale: sheet.gradeScale,
  display: sheet.display,
  subjects: row.subjects,
  coScholastic: row.coScholastic,
  totalObtained: row.totalObtained,
  totalMax: row.totalMax,
  graceTotal: row.graceTotal,
  percentage: row.percentage,
  grade: row.grade,
  gpa: row.gpa,
  cgpa: row.cgpa,
  result: row.result,
  failedSubjects: row.failedSubjects,
  compartmentSubjects: row.compartmentSubjects,
  rank: row.rank,
  classRank: row.classRank,
  sectionSize: sheet.statistics.students,
  classSize: sheet.classSize,
  sectionRanked: rankedIn(sheet.students, "rank"),
  classRanked: sheet.classRanked ?? null,
  sectionAverage: sheet.statistics.averagePercentage
});
