import { gradingService } from "../../grading/index.js";
import { roundTo } from "../../shared/utils/rounding.util.js";
import { exactPercent, percentOf, usesBands } from "./resultEngineMath.service.js";
import { coScholasticLine, graceFor, isCoScholastic, scholasticLine, withGrace } from "./resultSubjectLines.service.js";
import { round2, sumOf } from "../../../../common/utils/number.util.js";

/* Pure result computation: a policy + grade scales + one student's papers and marks
   -> subject lines, totals, grade, GPA, grace and result. No database access.

   Subjects arrive grouped: [{ subject, papers: [{ id, displayCode, component, gradingType,
   maxMarks, passMarks, mark }] }], where mark is null (not recorded) or
   { marksObtained, isAbsent, absenceReason, grade, gradeIsManual, remarks }. */

/* The policy configuration is in resultEngineConfig.service.js, subject lines and grace in
   resultSubjectLines.service.js, ranking and statistics in resultRanking.service.js; this file
   puts a student's result together and exports the whole engine */
export { BUILT_IN_POLICY, POLICY_FIELDS, displayOf, toConfig } from "./resultEngineConfig.service.js";
export { assignRanks, rankValue, statisticsOf } from "./resultRanking.service.js";

const OUTCOME_ORDER = { FAIL: 1, COMPARTMENT: 2, PASS: 3 };

/* Best N subjects count; mandatory ones always. Passed subjects are preferred, then higher %. */
const selectCounted = (policy, lines) => {
  const eligible = lines.filter(line => !line.excluded && line.status !== "NOT_RECORDED");
  const n = policy.bestOfSubjects;
  if (!n || eligible.length <= n) return lines.map(line => ({ ...line, counted: !line.excluded }));

  const mandatory = eligible.filter(line => line.isMandatory);
  const others = eligible
    .filter(line => !line.isMandatory)
    .sort(
      (a, b) =>
        Number(b.passed) - Number(a.passed) ||
        (b.percentage ?? 0) - (a.percentage ?? 0) ||
        a.subject.subjectCode.localeCompare(b.subject.subjectCode)
    );
  const chosen = new Set([...mandatory, ...others.slice(0, Math.max(0, n - mandatory.length))].map(l => l.subject.id));
  return lines.map(line => ({
    ...line,
    counted: line.status === "NOT_RECORDED" || chosen.has(line.subject.id)
  }));
};

const outcomeOf = (policy, lines, percentage, coScholastic) => {
  if (!lines.length) {
    if (!coScholastic.length || coScholastic.some(l => l.status === "NOT_RECORDED")) return "INCOMPLETE";
    return "PASS";
  }
  if (lines.some(line => line.status === "NOT_RECORDED")) return "INCOMPLETE";
  const counted = lines.filter(line => line.counted);
  if (!counted.length) return "INCOMPLETE";
  const failed = counted.filter(line => line.passed === false).length;
  const belowOverall =
    policy.overallMinPercent !== null && percentage !== null && percentage < policy.overallMinPercent;
  if (!failed && !belowOverall) return "PASS";
  if (!belowOverall && policy.maxCompartmentSubjects > 0 && failed <= policy.maxCompartmentSubjects) {
    return "COMPARTMENT";
  }
  return "FAIL";
};

const totalsOf = (ctx, lines) => {
  const { policy, scale } = ctx;
  const counted = lines.filter(line => line.counted);
  const recorded = counted.filter(line => line.status !== "NOT_RECORDED");
  const totalMax = round2(sumOf(counted.map(line => line.maxMarks)));
  const totalObtained = round2(
    sumOf(counted.map(line => (policy.graceCountsInTotal ? (line.marksAwarded ?? 0) : (line.marksObtained ?? 0))))
  );
  const percentage = recorded.length && totalMax ? percentOf(policy, totalObtained, totalMax) : null;
  const overall = usesBands(policy)
    ? gradingService.gradeFor(scale, percentage === null ? null : exactPercent(totalObtained, totalMax))
    : null;

  let gpa = null;
  if (policy.gradingMode === "GPA") {
    const pointed = counted.filter(line => line.gradePoint !== null && line.gradePoint !== undefined);
    const credits = sumOf(pointed.map(line => line.credits));
    if (credits > 0) {
      gpa = roundTo(
        sumOf(pointed.map(line => line.credits * line.gradePoint)) / credits,
        policy.gpaDecimals,
        policy.roundingMode
      );
    }
  }
  return {
    totalObtained,
    totalMax,
    percentage,
    grade: overall?.grade ?? null,
    gpa,
    graceTotal: round2(sumOf(counted.map(line => line.graceMarks ?? 0)))
  };
};

/* Grace for failed counted subjects, smallest need first, within the total limit */
const applyGrace = (ctx, lines) => {
  const { policy } = ctx;
  const candidates = lines
    .filter(line => line.counted && line.passed === false)
    .map(line => ({
      line,
      grace: graceFor(
        ctx,
        line,
        line.parts.filter(c => !c.excluded)
      )
    }))
    .filter(candidate => candidate.grace)
    .sort((a, b) => a.grace.total - b.grace.total);

  let used = 0;
  const granted = new Map();
  for (const { line, grace } of candidates) {
    if (used + grace.total > policy.graceMaxTotal) continue;
    used += grace.total;
    granted.set(line.subject.id, grace);
  }
  return lines.map(line => (granted.has(line.subject.id) ? withGrace(ctx, line, granted.get(line.subject.id)) : line));
};

const finish = (ctx, lines, coScholastic) => {
  const totals = totalsOf(ctx, lines);
  const exact = totals.percentage === null ? null : exactPercent(totals.totalObtained, totals.totalMax);
  const result = outcomeOf(ctx.policy, lines, exact, coScholastic);
  return { lines, totals, result };
};

const publicLine = ({ parts: _parts, forcedFail: _forcedFail, excluded: _excluded, minPercent: _min, ...line }) => line;

/* One student's result under a policy */
export const evaluateStudent = ({ policy, scale, coScale = scale, subjects }) => {
  const ctx = { policy, scale, coScale };
  const groups = subjects.filter(group => group.papers.length);
  const coScholastic = groups.filter(group => isCoScholastic(policy, group)).map(group => coScholasticLine(ctx, group));
  const initial = selectCounted(
    policy,
    groups.filter(group => !isCoScholastic(policy, group)).map(group => scholasticLine(ctx, group))
  );

  let outcome = finish(ctx, initial, coScholastic);
  if (policy.graceMaxTotal > 0 && (outcome.result === "FAIL" || outcome.result === "COMPARTMENT")) {
    const graced = finish(ctx, selectCounted(policy, applyGrace(ctx, outcome.lines)), coScholastic);
    /* Grace only stands when it improves the result */
    if (OUTCOME_ORDER[graced.result] > OUTCOME_ORDER[outcome.result]) outcome = graced;
  }

  const failed = outcome.lines.filter(line => line.counted && line.passed === false);
  return {
    subjects: outcome.lines.map(publicLine),
    coScholastic,
    ...outcome.totals,
    result: outcome.result,
    failedSubjects: failed.map(line => line.subject),
    compartmentSubjects: outcome.result === "COMPARTMENT" ? failed.map(line => line.subject) : []
  };
};
