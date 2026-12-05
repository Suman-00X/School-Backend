/* Small figures the result engine shares: whole grace marks, exact and display percentages,
   how absences are treated, whether grade bands apply */
import { roundTo } from "../../shared/utils/rounding.util.js";

/* Whole grace marks: 1.2 short -> 2 */
export const wholeMarks = need => Math.max(0, Math.ceil(need - 1e-9));

export const usesBands = policy => policy.gradingMode === "GRADES" || policy.gradingMode === "GPA";

export const treatmentOf = (policy, reason) =>
  ({ ABSENT: policy.absentTreatment, MEDICAL: policy.medicalTreatment, EXEMPT: policy.exemptTreatment })[
    reason ?? "ABSENT"
  ];

/* Exact percentage: pass/fail and grade bands are decided on this, never on a rounded figure */
export const exactPercent = (obtained, max) => (max > 0 ? (obtained / max) * 100 : null);

/* For display only */
export const percentOf = (policy, obtained, max) =>
  max > 0 ? roundTo(exactPercent(obtained, max), policy.percentageDecimals, policy.roundingMode) : null;
