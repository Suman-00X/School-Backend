/* Result policy configuration for the engine: the built-in policy, policy fields, a policy row
   turned into the engine's config, and what a report card displays */
import { usesBands } from "./resultEngineMath.service.js";

/* Today's rules, used when a school has no policy (D-09) */
export const BUILT_IN_POLICY = Object.freeze({
  id: null,
  name: "Standard (built-in)",
  gradingMode: "GRADES",
  gradeScaleId: null,
  coScholasticScaleId: null,
  gpaScale: null,
  usePaperPassMarks: true,
  subjectMinPercent: null,
  requirePassingGrade: true,
  requireComponentPass: true,
  overallMinPercent: null,
  maxCompartmentSubjects: 0,
  graceMaxPerSubject: 0,
  graceMaxTotal: 0,
  graceCountsInTotal: true,
  bestOfSubjects: null,
  absentTreatment: "ZERO_FAIL",
  medicalTreatment: "ZERO_FAIL",
  exemptTreatment: "EXCLUDE",
  rankingMethod: "COMPETITION",
  rankScope: "SECTION",
  rankFailedStudents: true,
  showRankToStudents: true,
  percentageDecimals: 2,
  gpaDecimals: 2,
  roundingMode: "HALF_UP",
  subjects: []
});

export const POLICY_FIELDS = Object.keys(BUILT_IN_POLICY).filter(key => !["id", "name", "subjects"].includes(key));

/* A policy row (+ subject rules) -> the config the engine reads. Rules are keyed by subject id. */
export const toConfig = policy => {
  const config = { ...BUILT_IN_POLICY };
  for (const key of POLICY_FIELDS) if (policy?.[key] !== undefined && policy[key] !== null) config[key] = policy[key];
  for (const key of ["gradeScaleId", "coScholasticScaleId", "gpaScale", "subjectMinPercent", "overallMinPercent"]) {
    config[key] = policy?.[key] ?? null;
  }
  config.bestOfSubjects = policy?.bestOfSubjects ?? null;
  config.id = policy?.id ?? null;
  config.name = policy?.name ?? BUILT_IN_POLICY.name;
  config.subjects = (policy?.subjects ?? []).map(rule => ({
    subjectId: rule.subjectId,
    category: rule.category ?? "SCHOLASTIC",
    credits: rule.credits ?? 1,
    isMandatory: rule.isMandatory ?? false,
    minPercent: rule.minPercent ?? null
  }));
  config.rules = new Map(config.subjects.map(rule => [rule.subjectId, rule]));
  return config;
};

/* Which parts of a result a report card shows */
export const displayOf = policy => ({
  marks: policy.gradingMode !== "PASS_FAIL",
  percentage: policy.gradingMode !== "PASS_FAIL",
  grades: usesBands(policy),
  gradePoints: policy.gradingMode === "GPA",
  rank: policy.rankingMethod !== "NONE",
  rankToStudents: policy.rankingMethod !== "NONE" && policy.showRankToStudents,
  sectionRank: policy.rankingMethod !== "NONE" && policy.rankScope !== "CLASS",
  classRank: policy.rankingMethod !== "NONE" && policy.rankScope !== "SECTION"
});
