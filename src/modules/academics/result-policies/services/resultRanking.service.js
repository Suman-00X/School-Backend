/* Ranking students and the statistics of a set of results (pure) */
import { roundTo } from "../../shared/utils/rounding.util.js";
import { sumOf } from "../../../../common/utils/number.util.js";

/* What students are ranked by: GPA in GPA mode, else percentage */
export const rankValue = (policy, row) => (policy.gradingMode === "GPA" ? row.gpa : row.percentage);

/* Ranks rows in place: COMPETITION (1, 2, 2, 4), DENSE (1, 2, 2, 3) or NONE */
export const assignRanks = (policy, rows, field = "rank") => {
  for (const row of rows) row[field] = null;
  if (policy.rankingMethod === "NONE") return rows;
  const ranked = rows
    /* Students with marks still missing are not ranked: a partial total is not comparable */
    .filter(
      row =>
        rankValue(policy, row) !== null &&
        row.result !== "INCOMPLETE" &&
        (policy.rankFailedStudents || row.result !== "FAIL")
    )
    .sort((a, b) => rankValue(policy, b) - rankValue(policy, a));
  ranked.forEach((row, index) => {
    const previous = ranked[index - 1];
    if (previous && rankValue(policy, row) === rankValue(policy, previous)) row[field] = previous[field];
    else row[field] = policy.rankingMethod === "DENSE" ? (previous ? previous[field] + 1 : 1) : index + 1;
  });
  return rows;
};

const average = values => (values.length ? sumOf(values) / values.length : null);

/* Pass counts, averages and per-subject figures of a set of students */
export const statisticsOf = (policy, students) => {
  const decided = students.filter(s => s.result !== "INCOMPLETE");
  const passed = decided.filter(s => s.result === "PASS").length;
  const compartment = decided.filter(s => s.result === "COMPARTMENT").length;
  /* Averages and the highest figure come from complete results only */
  const percentages = decided.map(s => s.percentage).filter(p => p !== null);
  const gpas = decided.map(s => s.gpa).filter(g => g !== null && g !== undefined);
  const subjectIds = [...new Map(students.flatMap(s => s.subjects).map(line => [line.subject.id, line])).values()];

  return {
    students: students.length,
    appeared: students.filter(s => s.percentage !== null).length,
    passed,
    compartment,
    failed: decided.length - passed - compartment,
    incomplete: students.length - decided.length,
    passPercentage: decided.length ? roundTo((passed / decided.length) * 100, 1) : null,
    averagePercentage: roundTo(average(percentages), policy.percentageDecimals, policy.roundingMode),
    highestPercentage: percentages.length ? Math.max(...percentages) : null,
    averageGpa: policy.gradingMode === "GPA" ? roundTo(average(gpas), policy.gpaDecimals, policy.roundingMode) : null,
    subjects: subjectIds.map(({ paperId, subject }) => {
      const lines = students.map(s => s.subjects.find(line => line.subject.id === subject.id)).filter(Boolean);
      const scores = lines.filter(line => line.status === "PRESENT").map(line => line.marksObtained);
      return {
        paperId,
        subject,
        average: roundTo(average(scores), 2),
        highest: scores.length ? Math.max(...scores) : null,
        lowest: scores.length ? Math.min(...scores) : null,
        passed: lines.filter(line => line.passed).length
      };
    })
  };
};
