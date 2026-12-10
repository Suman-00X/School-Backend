/* The result engine (result-policies/services/resultEngine.service.js) on its own: subject
   pass/fail by paper pass marks (33 of 100) and passing grade, theory + practical components,
   absent / medical / exempt treatment, not-recorded marks, compartment, overall minimum,
   grace marks, best-of-N with mandatory subjects, GPA by credits, co-scholastic grades,
   percentage rounding, ranks with ties (competition vs dense) and class statistics.

     node --test test/unit/academics/result-engine.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CBSE, CO_SCHOLASTIC, GRADING_FILES, GRADING_REDIRECT } from "./helpers/fixtures.js";
import { isolateModules } from "./helpers/isolate.js";

const ENGINE = "src/modules/academics/result-policies/services/resultEngine.service.js";
const load = isolateModules({
  files: {
    /* the engine's pieces (config, math, subject lines, ranking) load as they are */
    [ENGINE]: [
      "../../grading/index.js",
      "../../shared/utils/rounding.util.js",
      "../../../../common/utils/number.util.js",
      "./resultEngineMath.service.js",
      "./resultSubjectLines.service.js",
      "./resultEngineConfig.service.js",
      "./resultRanking.service.js"
    ],
    ...GRADING_FILES
  },
  redirect: GRADING_REDIRECT
});
const { BUILT_IN_POLICY, assignRanks, displayOf, evaluateStudent, statisticsOf, toConfig } = await load(ENGINE);

/* ---------- fixtures ---------- */

const subject = code => ({ id: `sub-${code}`, subjectCode: code, subjectName: code });
const scored = marksObtained => ({ marksObtained, isAbsent: false });
const away = (absenceReason = "ABSENT") => ({ isAbsent: true, absenceReason });
const paper = (id, mark, { max = 100, pass = 33, component = null, gradingType = "MARKS" } = {}) => ({
  id,
  displayCode: id,
  component,
  gradingType,
  maxMarks: max,
  passMarks: pass,
  mark
});
/* One subject with one paper of 100 (pass 33) */
const single = (code, mark, options) => ({ subject: subject(code), papers: [paper(code, mark, options)] });
/* Theory 80 (pass 27) + practical 20 (pass 7) */
const split = (code, theory, practical) => ({
  subject: subject(code),
  papers: [
    paper(`${code}-T`, theory, { max: 80, pass: 27, component: "THEORY" }),
    paper(`${code}-P`, practical, { max: 20, pass: 7, component: "PRACTICAL" })
  ]
});

const run = (subjects, policy = {}, { scale = CBSE, coScale = CO_SCHOLASTIC } = {}) =>
  evaluateStudent({ policy: toConfig(policy), scale, coScale, subjects });
const line = (result, code) => result.subjects.find(l => l.subject.subjectCode === code);

/* ---------- subjects ---------- */

describe("evaluateStudent: one subject", () => {
  it("passes at exactly 33 of 100 (grade D) and fails at 32 (E1)", () => {
    const pass = run([single("ENG", scored(33))]);
    assert.equal(pass.result, "PASS");
    assert.deepEqual([line(pass, "ENG").grade, line(pass, "ENG").passed], ["D", true]);

    const fail = run([single("ENG", scored(32))]);
    assert.equal(fail.result, "FAIL");
    assert.deepEqual([line(fail, "ENG").grade, line(fail, "ENG").passed], ["E1", false]);
    assert.deepEqual(fail.failedSubjects, [subject("ENG")]);
  });

  it("grades by percentage of the paper's maximum (40 of 50 is 80%: B1)", () => {
    const result = run([single("HIN", scored(40), { max: 50, pass: 17 })]);
    const hin = line(result, "HIN");
    assert.deepEqual([hin.percentage, hin.grade, hin.marksAwarded], [80, "B1", 40]);
  });

  it("fails on the passing grade even without pass marks (requirePassingGrade)", () => {
    const result = run([single("SCI", scored(30), { pass: null })]);
    assert.equal(line(result, "SCI").passed, false);
    assert.equal(run([single("SCI", scored(30), { pass: null })], { requirePassingGrade: false }).result, "PASS");
  });

  it("applies a subject minimum percentage above the pass marks", () => {
    assert.equal(run([single("MATH", scored(35))], { subjectMinPercent: 40 }).result, "FAIL");
    const perSubject = { subjects: [{ subjectId: "sub-MATH", minPercent: 40 }] };
    assert.equal(run([single("MATH", scored(35)), single("ENG", scored(35))], perSubject).failedSubjects.length, 1);
  });

  it("in PASS_FAIL mode keeps marks but gives no grade", () => {
    const result = run([single("ENG", scored(70))], { gradingMode: "PASS_FAIL" });
    assert.deepEqual([line(result, "ENG").grade, result.grade, result.result], [null, null, "PASS"]);
  });
});

describe("evaluateStudent: theory and practical components", () => {
  it("fails a subject whose theory is below its own pass marks, though the total passes", () => {
    const result = run([split("PHY", scored(26), scored(20))]);
    const phy = line(result, "PHY");
    assert.deepEqual([phy.marksObtained, phy.maxMarks, phy.passMarks, phy.passed], [46, 100, 34, false]);
    assert.equal(phy.components.length, 2);
  });

  it("judges the total against the summed pass marks when components need not pass", () => {
    const result = run([split("PHY", scored(26), scored(20))], { requireComponentPass: false });
    assert.equal(line(result, "PHY").passed, true);
    assert.equal(line(result, "PHY").grade, "C2");
  });

  it("fails the subject outright when one component is absent (counted as zero)", () => {
    const result = run([split("CHE", away(), scored(20))]);
    const che = line(result, "CHE");
    assert.deepEqual([che.status, che.marksObtained, che.passed], ["PRESENT", 20, false]);
    assert.equal(result.result, "FAIL");
  });

  it("drops an exempt component and judges the rest out of its own maximum", () => {
    const result = run([split("BIO", scored(60), away("EXEMPT"))]);
    const bio = line(result, "BIO");
    assert.deepEqual([bio.maxMarks, bio.marksObtained, bio.percentage, bio.grade], [80, 60, 75, "B1"]);
    assert.equal(bio.passed, true);
  });
});

describe("evaluateStudent: absent, medical, exempt and missing marks", () => {
  it("counts an absence as zero and a fail by default (grade AB)", () => {
    const result = run([single("ENG", scored(80)), single("MATH", away())]);
    const math = line(result, "MATH");
    assert.deepEqual([math.status, math.grade, math.percentage, math.passed], ["ABSENT", "AB", 0, false]);
    assert.deepEqual([result.totalObtained, result.totalMax, result.percentage], [80, 200, 40]);
    assert.equal(result.result, "FAIL");
  });

  it("leaves an absence out of the result when the policy excludes it", () => {
    const result = run([single("ENG", scored(80)), single("MATH", away())], { absentTreatment: "EXCLUDE" });
    const math = line(result, "MATH");
    assert.deepEqual([math.grade, math.passed, math.counted], ["AB", null, false]);
    assert.deepEqual([result.totalMax, result.percentage, result.result], [100, 80, "PASS"]);
  });

  it("treats a medical absence by its own rule", () => {
    const subjects = [single("ENG", scored(80)), single("MATH", away("MEDICAL"))];
    assert.equal(run(subjects).result, "FAIL");
    assert.equal(run(subjects, { medicalTreatment: "EXCLUDE" }).result, "PASS");
  });

  it("excludes an exempt subject by default (grade EX)", () => {
    const result = run([single("ENG", scored(80)), single("SAN", away("EXEMPT"))]);
    assert.deepEqual([line(result, "SAN").grade, line(result, "SAN").status], ["EX", "EXEMPT"]);
    assert.deepEqual([result.totalMax, result.result], [100, "PASS"]);
  });

  it("is INCOMPLETE while any mark is not recorded", () => {
    const result = run([single("ENG", scored(80)), single("MATH", null)]);
    assert.equal(line(result, "MATH").status, "NOT_RECORDED");
    assert.equal(result.result, "INCOMPLETE");
  });

  it("lists a subject with marks pending as pending, not under failed subjects", () => {
    const result = run([single("ENG", scored(10)), single("MATH", null)]);
    assert.equal(line(result, "MATH").passed, null);
    assert.deepEqual(result.failedSubjects, [subject("ENG")]);
    assert.deepEqual(run([single("ENG", scored(80)), single("MATH", null)]).failedSubjects, []);
  });

  it("is INCOMPLETE with no subjects at all", () => {
    assert.equal(run([]).result, "INCOMPLETE");
  });
});

describe("evaluateStudent: compartment and overall minimum", () => {
  const three = (a, b, c) => [single("ENG", scored(a)), single("MATH", scored(b)), single("SCI", scored(c))];

  it("allows a compartment in up to maxCompartmentSubjects failed subjects", () => {
    const result = run(three(70, 20, 60), { maxCompartmentSubjects: 1 });
    assert.equal(result.result, "COMPARTMENT");
    assert.deepEqual(result.compartmentSubjects, [subject("MATH")]);
  });

  it("fails with more failed subjects than the compartment allows", () => {
    const result = run(three(70, 20, 25), { maxCompartmentSubjects: 1 });
    assert.equal(result.result, "FAIL");
    assert.deepEqual(result.compartmentSubjects, []);
  });

  it("fails below the overall minimum even when every subject passes", () => {
    /* 35 + 35 + 40 = 110 of 300: 36.67% */
    const result = run(three(35, 35, 40), { overallMinPercent: 40, maxCompartmentSubjects: 2 });
    assert.equal(result.percentage, 36.67);
    assert.equal(result.result, "FAIL");
    assert.equal(run(three(40, 40, 40), { overallMinPercent: 40 }).result, "PASS");
  });
});

describe("evaluateStudent: grace marks", () => {
  const GRACE = { graceMaxPerSubject: 5, graceMaxTotal: 10 };

  it("gives the smallest whole-mark grace that passes (30 + 3 = 33, grade D)", () => {
    const result = run([single("MATH", scored(30)), single("ENG", scored(60))], GRACE);
    const math = line(result, "MATH");
    assert.deepEqual([math.graceMarks, math.marksObtained, math.marksAwarded, math.grade], [3, 30, 33, "D"]);
    assert.deepEqual([result.result, result.graceTotal, result.totalObtained], ["PASS", 3, 93]);
  });

  it("rounds a fractional shortfall up to whole marks (32.5 needs 1)", () => {
    const result = run([single("MATH", scored(32.5))], GRACE);
    assert.deepEqual([line(result, "MATH").graceMarks, line(result, "MATH").marksAwarded], [1, 33.5]);
  });

  it("gives none when the need is above the per-subject limit", () => {
    const result = run([single("MATH", scored(27))], GRACE);
    assert.deepEqual([result.result, line(result, "MATH").graceMarks], ["FAIL", 0]);
  });

  it("gives none to an absent subject", () => {
    assert.equal(run([single("MATH", away())], GRACE).result, "FAIL");
  });

  it("serves the smallest needs first within the total limit, and keeps it when it improves the result", () => {
    /* MATH needs 3, SCI 4: only 3 fit in a total of 5, leaving one failed subject (compartment) */
    const result = run([single("MATH", scored(30)), single("SCI", scored(29))], {
      graceMaxPerSubject: 5,
      graceMaxTotal: 5,
      maxCompartmentSubjects: 1
    });
    assert.equal(result.result, "COMPARTMENT");
    assert.deepEqual([line(result, "MATH").graceMarks, line(result, "SCI").graceMarks], [3, 0]);
    assert.deepEqual(result.compartmentSubjects, [subject("SCI")]);
  });

  it("drops grace that would not change the result", () => {
    const result = run([single("MATH", scored(30)), single("SCI", scored(29))], {
      graceMaxPerSubject: 5,
      graceMaxTotal: 5
    });
    assert.equal(result.result, "FAIL");
    assert.deepEqual([result.graceTotal, line(result, "MATH").graceMarks], [0, 0]);
  });

  it("keeps grace out of the total when graceCountsInTotal is off", () => {
    const result = run([single("MATH", scored(30)), single("ENG", scored(60))], {
      ...GRACE,
      graceCountsInTotal: false
    });
    assert.deepEqual([result.result, result.totalObtained, result.graceTotal], ["PASS", 90, 3]);
  });

  it("raises each failed component to its own pass marks", () => {
    const result = run([split("PHY", scored(25), scored(6))], GRACE);
    const phy = line(result, "PHY");
    assert.equal(phy.graceMarks, 3);
    assert.deepEqual(
      phy.components.map(c => c.graceMarks),
      [2, 1]
    );
    assert.equal(result.result, "PASS");
  });
});

describe("evaluateStudent: best of N subjects", () => {
  const six = () => [
    single("ENG", scored(80)),
    single("HIN", scored(70)),
    single("MATH", scored(90)),
    single("SCI", scored(60)),
    single("SOC", scored(50)),
    single("IT", scored(20))
  ];

  it("counts the best five and leaves a failed sixth out of the result", () => {
    const result = run(six(), { bestOfSubjects: 5 });
    assert.equal(line(result, "IT").counted, false);
    assert.deepEqual([result.totalObtained, result.totalMax, result.percentage, result.result], [350, 500, 70, "PASS"]);
  });

  it("always counts a mandatory subject, even the weakest", () => {
    const result = run(six(), { bestOfSubjects: 5, subjects: [{ subjectId: "sub-IT", isMandatory: true }] });
    assert.equal(line(result, "IT").counted, true);
    assert.equal(line(result, "SOC").counted, false);
    assert.equal(result.result, "FAIL");
  });

  it("counts every subject when there are no more than N", () => {
    const result = run(six().slice(0, 5), { bestOfSubjects: 5 });
    assert.ok(result.subjects.every(l => l.counted));
  });
});

describe("evaluateStudent: GPA, co-scholastic and rounding", () => {
  it("weights grade points by credits in GPA mode", () => {
    /* MATH A1 (10) x 4 credits, ENG B2 (7) x 2 credits: 54 / 6 = 9 */
    const result = run([single("MATH", scored(95)), single("ENG", scored(65))], {
      gradingMode: "GPA",
      subjects: [
        { subjectId: "sub-MATH", credits: 4 },
        { subjectId: "sub-ENG", credits: 2 }
      ]
    });
    assert.deepEqual(
      result.subjects.map(l => l.gradePoint),
      [10, 7]
    );
    assert.equal(result.gpa, 9);
  });

  it("rounds the GPA to gpaDecimals", () => {
    const result = run([single("A", scored(95)), single("B", scored(85)), single("C", scored(85))], {
      gradingMode: "GPA"
    });
    assert.equal(result.gpa, 9.33);
    assert.equal(run([single("A", scored(95))], { gradingMode: "GRADES" }).gpa, null);
  });

  it("shows a grade-only subject with its descriptor, outside the totals", () => {
    const art = {
      subject: subject("ART"),
      papers: [paper("ART", { grade: "a", gradeIsManual: true, isAbsent: false }, { gradingType: "GRADE", max: null })]
    };
    const result = run([single("ENG", scored(50)), art]);
    assert.equal(result.subjects.length, 1);
    assert.deepEqual(
      result.coScholastic.map(l => [l.grade, l.remark, l.counted]),
      [["a", "Outstanding", false]]
    );
    assert.equal(result.totalMax, 100);
  });

  it("is PASS with only co-scholastic subjects recorded", () => {
    const pe = { subject: subject("PE"), papers: [paper("PE", { grade: "B" }, { gradingType: "GRADE", max: null })] };
    assert.equal(run([pe]).result, "PASS");
  });

  it("rounds the percentage by the policy's decimals and mode, and grades on the exact figure", () => {
    const subjects = [single("A", scored(66)), single("B", scored(67)), single("C", scored(67.0))];
    /* 200 / 300 = 66.666...% */
    assert.equal(run(subjects).percentage, 66.67);
    assert.equal(run(subjects, { percentageDecimals: 1 }).percentage, 66.7);
    assert.equal(run(subjects, { roundingMode: "DOWN" }).percentage, 66.66);
    assert.equal(run(subjects).grade, "B2");
  });
});

/* ---------- ranks ---------- */

const rows = (...percentages) => percentages.map((percentage, i) => ({ id: i, percentage, result: "PASS" }));
const ranksOf = list => list.map(row => row.rank);

describe("assignRanks", () => {
  it("COMPETITION ranking skips after a tie (1, 2, 2, 4)", () => {
    assert.deepEqual(ranksOf(assignRanks(toConfig({}), rows(90, 85.5, 85.5, 80))), [1, 2, 2, 4]);
  });

  it("DENSE ranking does not skip (1, 2, 2, 3)", () => {
    assert.deepEqual(
      ranksOf(assignRanks(toConfig({ rankingMethod: "DENSE" }), rows(90, 85.5, 85.5, 80))),
      [1, 2, 2, 3]
    );
  });

  it("ranks in descending order whatever the input order, and ties at the top share rank 1", () => {
    assert.deepEqual(ranksOf(assignRanks(toConfig({}), rows(70, 99, 99, 85))), [4, 1, 1, 3]);
  });

  it("does not rank incomplete results or missing percentages", () => {
    const list = rows(90, null, 80);
    list[2].result = "INCOMPLETE";
    assert.deepEqual(ranksOf(assignRanks(toConfig({}), list)), [1, null, null]);
  });

  it("ranks failed students unless the policy says not to", () => {
    const list = () => [...rows(90, 60), { id: 9, percentage: 70, result: "FAIL" }];
    assert.deepEqual(ranksOf(assignRanks(toConfig({}), list())), [1, 3, 2]);
    assert.deepEqual(ranksOf(assignRanks(toConfig({ rankFailedStudents: false }), list())), [1, 2, null]);
  });

  it("ranks by GPA in GPA mode, into the field asked for", () => {
    const list = [
      { gpa: 8.5, percentage: 90, result: "PASS" },
      { gpa: 9.1, percentage: 80, result: "PASS" }
    ];
    assignRanks(toConfig({ gradingMode: "GPA" }), list, "classRank");
    assert.deepEqual(
      list.map(r => [r.classRank, r.rank]),
      [
        [2, undefined],
        [1, undefined]
      ]
    );
  });

  it("clears every rank when ranking is off", () => {
    const list = rows(90, 80).map(row => ({ ...row, rank: 7 }));
    assert.deepEqual(ranksOf(assignRanks(toConfig({ rankingMethod: "NONE" }), list)), [null, null]);
  });
});

/* ---------- statistics, config, display ---------- */

describe("statisticsOf", () => {
  const student = (percentage, result, maths) => ({
    percentage,
    gpa: null,
    result,
    subjects: [{ paperId: "m", subject: subject("MATH"), status: "PRESENT", marksObtained: maths, passed: maths >= 33 }]
  });

  it("counts results, and averages complete results only", () => {
    const stats = statisticsOf(toConfig({}), [
      student(80, "PASS", 80),
      student(30, "FAIL", 30),
      student(50, "COMPARTMENT", 20),
      student(45, "INCOMPLETE", 45)
    ]);
    assert.deepEqual(
      [stats.students, stats.passed, stats.compartment, stats.failed, stats.incomplete, stats.appeared],
      [4, 1, 1, 1, 1, 4]
    );
    assert.equal(stats.passPercentage, 33.3);
    assert.equal(stats.averagePercentage, 53.33);
    assert.equal(stats.highestPercentage, 80);
    assert.equal(stats.averageGpa, null);
    assert.deepEqual(
      [stats.subjects[0].average, stats.subjects[0].highest, stats.subjects[0].lowest, stats.subjects[0].passed],
      [43.75, 80, 20, 2]
    );
  });

  it("has null figures for an empty set", () => {
    const stats = statisticsOf(toConfig({}), []);
    assert.deepEqual([stats.passPercentage, stats.averagePercentage, stats.highestPercentage], [null, null, null]);
  });
});

describe("toConfig and displayOf", () => {
  it("falls back to the built-in rules (CBSE-like defaults) for missing or null fields", () => {
    const config = toConfig({ name: "Middle school", absentTreatment: null, graceMaxPerSubject: 2 });
    assert.equal(config.absentTreatment, BUILT_IN_POLICY.absentTreatment);
    assert.equal(config.graceMaxPerSubject, 2);
    assert.equal(config.name, "Middle school");
    assert.equal(toConfig(null).name, BUILT_IN_POLICY.name);
    assert.equal(toConfig(null).rankingMethod, "COMPETITION");
  });

  it("gives subject rules their defaults, keyed by subject id", () => {
    const config = toConfig({ subjects: [{ subjectId: "s1", credits: 3 }] });
    assert.deepEqual(config.rules.get("s1"), {
      subjectId: "s1",
      category: "SCHOLASTIC",
      credits: 3,
      isMandatory: false,
      minPercent: null
    });
  });

  it("shows what the grading mode and rank scope call for", () => {
    assert.deepEqual(displayOf(toConfig({ gradingMode: "PASS_FAIL", rankingMethod: "NONE" })), {
      marks: false,
      percentage: false,
      grades: false,
      gradePoints: false,
      rank: false,
      rankToStudents: false,
      sectionRank: false,
      classRank: false
    });
    const gpa = displayOf(toConfig({ gradingMode: "GPA", rankScope: "BOTH", showRankToStudents: false }));
    assert.deepEqual(
      [gpa.grades, gpa.gradePoints, gpa.sectionRank, gpa.classRank, gpa.rankToStudents],
      [true, true, true, true, false]
    );
  });
});
