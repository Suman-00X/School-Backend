/* One subject's line for one student: papers, pass/fail with grace, scholastic and co-scholastic
   subjects (pure, no database access) */
import { gradingService } from "../../grading/index.js";
import { exactPercent, percentOf, treatmentOf, usesBands, wholeMarks } from "./resultEngineMath.service.js";
import { round2, sumOf } from "../../../../common/utils/number.util.js";

/* One paper of a subject for one student */
const componentOf = (policy, paper) => {
  const base = {
    paperId: paper.id,
    displayCode: paper.displayCode,
    component: paper.component ?? null,
    maxMarks: paper.maxMarks,
    passMarks: paper.passMarks
  };
  const mark = paper.mark;
  if (!mark) return { ...base, status: "NOT_RECORDED", marksObtained: null };
  if (mark.isAbsent) {
    const reason = mark.absenceReason ?? "ABSENT";
    return {
      ...base,
      status: reason === "EXEMPT" ? "EXEMPT" : "ABSENT",
      absenceReason: reason,
      marksObtained: null,
      excluded: treatmentOf(policy, reason) === "EXCLUDE"
    };
  }
  return {
    ...base,
    status: paper.gradingType === "GRADE" ? "GRADED" : "PRESENT",
    marksObtained: mark.marksObtained ?? null,
    grade: paper.gradingType === "GRADE" || mark.gradeIsManual ? (mark.grade ?? null) : null,
    remarks: mark.remarks ?? null
  };
};

const awardedOf = (component, grace) => (component.marksObtained ?? 0) + (grace.components[component.paperId] ?? 0);

/* Pass/fail of a marks subject with some grace applied -> { passed, awarded, percentage, band } */
const judge = (ctx, line, counted, grace) => {
  const { policy, scale } = ctx;
  const awarded = round2(sumOf(counted.map(c => awardedOf(c, grace))) + grace.extra);
  const percentage = percentOf(policy, awarded, line.maxMarks);
  const exact = exactPercent(awarded, line.maxMarks);
  const band = usesBands(policy) ? gradingService.gradeFor(scale, exact) : null;

  let passed = !line.forcedFail;
  if (policy.usePaperPassMarks) {
    const withPass = counted.filter(c => c.passMarks !== null && c.passMarks !== undefined);
    if (counted.length > 1 && policy.requireComponentPass) {
      passed &&= withPass.every(c => awardedOf(c, grace) >= c.passMarks);
    } else if (withPass.length) {
      passed &&= awarded >= sumOf(withPass.map(c => c.passMarks));
    }
  }
  const minPercent = line.minPercent ?? policy.subjectMinPercent;
  if (minPercent !== null && minPercent !== undefined) passed &&= exact >= minPercent;
  if (usesBands(policy) && policy.requirePassingGrade && band) passed &&= band.isPassing;
  return { passed, awarded, percentage, band };
};

export const NO_GRACE = Object.freeze({ components: {}, extra: 0, total: 0 });

/* Smallest whole-mark grace that passes a failed subject, within the per-subject limit, or null */
export const graceFor = (ctx, line, counted) => {
  const { policy, scale } = ctx;
  if (!(policy.graceMaxPerSubject > 0) || line.forcedFail || line.status !== "PRESENT") return null;

  const components = {};
  const perComponent = policy.usePaperPassMarks && counted.length > 1 && policy.requireComponentPass;
  if (perComponent) {
    for (const c of counted) {
      const need = c.passMarks === null || c.passMarks === undefined ? 0 : wholeMarks(c.passMarks - c.marksObtained);
      if (need > 0) components[c.paperId] = need;
    }
  }
  const awardedNow = sumOf(counted.map(c => awardedOf(c, { components })));
  const needs = [0];
  if (policy.usePaperPassMarks && !perComponent) {
    const passTotal = sumOf(
      counted.filter(c => c.passMarks !== null && c.passMarks !== undefined).map(c => c.passMarks)
    );
    needs.push(passTotal - awardedNow);
  }
  const minPercent = line.minPercent ?? policy.subjectMinPercent;
  if (minPercent !== null && minPercent !== undefined) needs.push((minPercent * line.maxMarks) / 100 - awardedNow);
  const lowestPassing = usesBands(policy) && policy.requirePassingGrade && gradingService.lowestPassingPercent(scale);
  if (lowestPassing) needs.push((lowestPassing * line.maxMarks) / 100 - awardedNow);

  const grace = { components, extra: wholeMarks(Math.max(...needs)) };
  const total = () => sumOf(Object.values(grace.components)) + grace.extra;
  /* Rounding of percentages can leave it a fraction short: add whole marks until it passes */
  while (!judge(ctx, line, counted, grace).passed && total() <= policy.graceMaxPerSubject) grace.extra += 1;
  if (total() > policy.graceMaxPerSubject || awardedNow + grace.extra > line.maxMarks) return null;
  return { ...grace, total: total() };
};

/* A subject's line with a grace applied (NO_GRACE for none) */
export const withGrace = (ctx, line, grace) => {
  const { policy } = ctx;
  const counted = line.parts.filter(c => !c.excluded);
  const verdict = judge(ctx, line, counted, grace);
  const manualGrade = line.parts.length === 1 ? line.parts[0].grade : null;
  return {
    ...line,
    graceMarks: grace.total,
    marksAwarded: line.marksObtained === null ? null : verdict.awarded,
    percentage: line.status === "ABSENT" ? 0 : verdict.percentage,
    grade: line.status === "ABSENT" ? "AB" : usesBands(policy) ? (manualGrade ?? verdict.band?.grade ?? null) : null,
    gradePoint: policy.gradingMode === "GPA" ? (verdict.band?.gradePoint ?? null) : null,
    remark: usesBands(policy) ? (verdict.band?.remark ?? null) : null,
    passed: verdict.passed,
    components: line.components?.map(c => ({ ...c, graceMarks: grace.components[c.paperId] ?? 0 }))
  };
};

/* A scholastic subject (counts toward results), before grace */
export const scholasticLine = (ctx, group) => {
  const { policy } = ctx;
  const rule = policy.rules.get(group.subject.id);
  const parts = group.papers.map(paper => componentOf(policy, paper));
  const split = parts.length > 1 || Boolean(parts[0].component);
  const line = {
    paperId: parts[0].paperId,
    subject: group.subject,
    category: "SCHOLASTIC",
    credits: rule?.credits ?? 1,
    isMandatory: rule?.isMandatory ?? false,
    minPercent: rule?.minPercent ?? null,
    maxMarks: sumOf(parts.map(c => c.maxMarks ?? 0)),
    passMarks: parts.some(c => c.passMarks !== null && c.passMarks !== undefined)
      ? sumOf(parts.map(c => c.passMarks ?? 0))
      : null,
    marksObtained: null,
    graceMarks: 0,
    marksAwarded: null,
    percentage: null,
    grade: null,
    gradePoint: null,
    remark: null,
    status: "PRESENT",
    passed: false,
    counted: true,
    excluded: false,
    components: split ? parts.map(({ excluded: _excluded, ...c }) => c) : undefined,
    parts
  };

  /* Marks pending: neither passed nor failed, so never under "Failed in" */
  if (parts.some(c => c.status === "NOT_RECORDED")) return { ...line, status: "NOT_RECORDED", passed: null };

  const counted = parts.filter(c => !c.excluded);
  if (!counted.length) {
    const exempt = parts.every(c => c.status === "EXEMPT");
    return {
      ...line,
      status: exempt ? "EXEMPT" : "ABSENT",
      absenceReason: parts[0].absenceReason,
      grade: exempt ? "EX" : "AB",
      passed: null,
      counted: false,
      excluded: true
    };
  }

  const present = counted.filter(c => c.status === "PRESENT");
  const absent = counted.filter(c => c.status !== "PRESENT");
  const evaluated = {
    ...line,
    maxMarks: sumOf(counted.map(c => c.maxMarks)),
    passMarks: counted.some(c => c.passMarks !== null && c.passMarks !== undefined)
      ? sumOf(counted.map(c => c.passMarks ?? 0))
      : null,
    marksObtained: present.length ? round2(sumOf(present.map(c => c.marksObtained))) : null,
    status: present.length ? "PRESENT" : "ABSENT",
    absenceReason: present.length ? undefined : absent[0].absenceReason,
    /* An absence counted as zero fails the subject outright (no grace) */
    forcedFail: absent.length > 0
  };
  return withGrace(ctx, evaluated, NO_GRACE);
};

/* A co-scholastic or grade-only subject: shown with its grade and descriptor, never counted */
export const coScholasticLine = (ctx, group) => {
  const { policy, coScale } = ctx;
  const parts = group.papers.map(paper => componentOf(policy, paper));
  const graded = parts.every(c => c.status === "GRADED" || c.status === "NOT_RECORDED" || c.marksObtained === null);
  const status = parts.some(c => c.status === "NOT_RECORDED")
    ? "NOT_RECORDED"
    : parts.every(c => c.status === "ABSENT" || c.status === "EXEMPT")
      ? parts[0].status
      : graded && group.papers.every(p => p.gradingType === "GRADE")
        ? "GRADED"
        : "PRESENT";

  const line = {
    paperId: parts[0].paperId,
    subject: group.subject,
    category: "CO_SCHOLASTIC",
    status,
    grade: null,
    remark: null,
    teacherRemarks:
      parts
        .map(c => c.remarks)
        .filter(Boolean)
        .join("; ") || null,
    counted: false,
    components: parts.length > 1 ? parts.map(({ excluded: _excluded, ...c }) => c) : undefined
  };
  if (status === "NOT_RECORDED") return line;
  if (status === "ABSENT" || status === "EXEMPT") return { ...line, grade: status === "EXEMPT" ? "EX" : "AB" };

  if (group.papers.every(p => p.gradingType === "GRADE")) {
    const grade = parts.length === 1 ? parts[0].grade : null;
    return { ...line, grade, remark: gradingService.bandForGrade(coScale, grade)?.remark ?? null };
  }
  const maxMarks = sumOf(parts.map(c => c.maxMarks ?? 0));
  const marksObtained = round2(sumOf(parts.map(c => c.marksObtained ?? 0)));
  const percentage = percentOf(policy, marksObtained, maxMarks);
  const band = gradingService.gradeFor(coScale, percentage);
  const manual = parts.length === 1 ? parts[0].grade : null;
  return {
    ...line,
    maxMarks,
    marksObtained,
    percentage,
    grade: manual ?? band?.grade ?? null,
    remark: (manual ? gradingService.bandForGrade(coScale, manual) : band)?.remark ?? null
  };
};

export const isCoScholastic = (policy, group) =>
  policy.rules.get(group.subject.id)?.category === "CO_SCHOLASTIC" ||
  group.papers.every(p => p.gradingType === "GRADE");
