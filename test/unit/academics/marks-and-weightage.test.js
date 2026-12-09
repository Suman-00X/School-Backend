/* Marks entry checks (marks/services/marks.service.js buildRow: marks within the paper's
   maximum, absent rows, automatic grades from the scale at a boundary, manual grades, grade-only
   papers on the co-scholastic scale) and weighted scheme results (assessment-schemes
   schemeWeighting.service.js, split out of schemeResult.service.js: Term 1 40% + Term 2 60%, rescaled weights for exempt or excluded
   exams, an absence counted as 0%, weighted pass marks, CGPA by credits).

     node --test test/unit/academics/marks-and-weightage.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CBSE, CO_SCHOLASTIC, GRADING_FILES, GRADING_REDIRECT } from "./helpers/fixtures.js";
import { isolateModules } from "./helpers/isolate.js";

const MARKS = "src/modules/academics/marks/services/marks.service.js";
const SCHEME = "src/modules/academics/assessment-schemes/services/schemeWeighting.service.js";
const ENGINE = "src/modules/academics/result-policies/services/resultEngine.service.js";
const load = isolateModules({
  files: {
    [MARKS]: ["../../../../common/http/errors.js", "../../grading/index.js"],
    [SCHEME]: ["../../shared/utils/rounding.util.js", "../../../../common/utils/number.util.js"],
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
const { buildRow } = await load(MARKS);
const { cgpaOf, weightedSubject } = await load(SCHEME);
const { toConfig } = await load(ENGINE);

/* ---------- marks entry ---------- */

const PAPER = {
  id: "p-math",
  displayCode: "MATH-T1",
  gradingType: "MARKS",
  maxMarks: 80,
  passMarks: 27,
  sectionId: "s-9a",
  subjectId: "sub-math",
  academicYearId: "y-2026",
  examId: "e-t1"
};
const ART = { ...PAPER, id: "p-art", displayCode: "ART-T1", gradingType: "GRADE", maxMarks: null, passMarks: null };
/* The per-request loader: the paper and its scales without a database */
const loaderOf = (paper, scales = { scale: CBSE, coScale: CO_SCHOLASTIC }) => ({
  paper: async () => paper,
  scalesFor: async () => scales
});
const row = (entry, paper = PAPER, scales) =>
  buildRow(
    { tenantId: "t" },
    { studentId: "st-1", examPaperId: paper.id, isAbsent: false, ...entry },
    "tch-1",
    loaderOf(paper, scales)
  );

describe("marks entry: marks papers", () => {
  it("grades from the scale on the paper's percentage (72.8 of 80 is 91%: A1)", async () => {
    const saved = await row({ marksObtained: 72.8 });
    assert.deepEqual(
      [saved.marksObtained, saved.grade, saved.gradeIsManual, saved.evaluatedBy],
      [72.8, "A1", false, "tch-1"]
    );
    assert.equal((await row({ marksObtained: 72.79 })).grade, "A2");
  });

  it("gives E1 just under 33% and D at it", async () => {
    assert.equal((await row({ marksObtained: 26.4 })).grade, "D");
    assert.equal((await row({ marksObtained: 26.39 })).grade, "E1");
  });

  it("accepts the maximum and refuses more", async () => {
    assert.equal((await row({ marksObtained: 80 })).grade, "A1");
    await assert.rejects(row({ marksObtained: 80.5 }), {
      message: "marksObtained cannot exceed the paper's maximum of 80"
    });
  });

  it("requires marks unless absent", async () => {
    await assert.rejects(row({}), /MATH-T1 is marked out of 80: send marksObtained/);
  });

  it("saves an absence with no marks and no grade (reason ABSENT unless given)", async () => {
    const saved = await row({ isAbsent: true });
    assert.deepEqual([saved.marksObtained, saved.grade, saved.absenceReason], [null, null, "ABSENT"]);
    assert.equal((await row({ isAbsent: true, absenceReason: "MEDICAL" })).absenceReason, "MEDICAL");
  });

  it("refuses marks or a grade sent with an absence (AUD-137)", async () => {
    await assert.rejects(row({ isAbsent: true, marksObtained: 50 }), /An absent student has no marks or grade/);
    await assert.rejects(row({ isAbsent: true, grade: "A1" }), /An absent student has no marks or grade/);
  });

  it("keeps a teacher's own grade over the scale", async () => {
    const saved = await row({ marksObtained: 40, grade: "B1" });
    assert.deepEqual([saved.grade, saved.gradeIsManual], ["B1", true]);
  });

  it("leaves the grade empty when the school has no scale", async () => {
    assert.equal((await row({ marksObtained: 60 }, PAPER, { scale: null, coScale: null })).grade, null);
  });
});

describe("marks entry: grade-only papers", () => {
  it("takes a grade on the co-scholastic scale, spelled as the scale spells it", async () => {
    const saved = await row({ grade: "b" }, ART);
    assert.deepEqual([saved.grade, saved.gradeIsManual, saved.marksObtained], ["B", true, null]);
  });

  it("refuses a grade not on the scale, listing the scale's grades", async () => {
    await assert.rejects(row({ grade: "A1" }, ART), {
      message: "Grade A1 is not on the CBSE co-scholastic (A-C) scale (A, B, C)"
    });
  });

  it("refuses marks, and requires a grade unless absent", async () => {
    await assert.rejects(row({ marksObtained: 8, grade: "A" }, ART), /graded without marks: send a grade/);
    await assert.rejects(row({}, ART), /grade is required/);
    const absent = await row({ isAbsent: true }, ART);
    assert.deepEqual([absent.grade, absent.gradeIsManual], [null, false]);
  });

  it("accepts any grade when the school has no co-scholastic scale", async () => {
    assert.equal((await row({ grade: "Good" }, ART, { scale: null, coScale: null })).grade, "Good");
  });
});

/* ---------- weighted scheme results ---------- */

const SUBJECT = { id: "sub-sci", subjectCode: "SCI" };
const present = (marksObtained, maxMarks = 100, passMarks = 33) => ({
  status: "PRESENT",
  counted: true,
  marksObtained,
  maxMarks,
  passMarks,
  percentage: (marksObtained / maxMarks) * 100,
  grade: null
});
const entry = (id, weight, line) => ({ exam: { id, examName: id }, weight, line });
const weigh = (entries, policy = toConfig({})) => weightedSubject(SUBJECT, entries, policy);

describe("weighted subjects: Term 1 40% + Term 2 60%", () => {
  it("weights each exam's percentage, and the pass marks the same way", () => {
    const { paper, exams } = weigh([entry("T1", 40, present(50)), entry("T2", 60, present(80))]);
    assert.deepEqual(paper.mark, { marksObtained: 68, isAbsent: false });
    assert.deepEqual([paper.maxMarks, paper.passMarks, paper.id], [100, 33, "weighted:sub-sci"]);
    assert.deepEqual(
      exams.map(e => [e.examId, e.weight, e.percentage]),
      [
        ["T1", 40, 50],
        ["T2", 60, 80]
      ]
    );
  });

  it("works on percentages when the papers have different maximums", () => {
    /* 40/50 = 80% (pass 17/50 = 34%), 60/100 = 60% (pass 33%) */
    const { paper } = weigh([entry("T1", 40, present(40, 50, 17)), entry("T2", 60, present(60))]);
    assert.deepEqual([paper.mark.marksObtained, paper.passMarks], [68, 33.4]);
  });

  it("normalises weights that do not add up to 100, rounding to 2 decimals", () => {
    const { paper } = weigh([entry("UT1", 1, present(70)), entry("UT2", 1, present(71)), entry("UT3", 1, present(71))]);
    assert.equal(paper.mark.marksObtained, 70.67);
  });

  it("counts an absence counted as zero as 0% of its weight", () => {
    const absent = {
      status: "ABSENT",
      counted: true,
      maxMarks: 100,
      passMarks: 33,
      marksObtained: null,
      percentage: 0
    };
    const { paper } = weigh([entry("T1", 40, absent), entry("T2", 60, present(80))]);
    assert.equal(paper.mark.marksObtained, 48);
  });

  it("drops an exempt or excluded exam and rescales the other weights", () => {
    const exempt = { status: "EXEMPT", counted: false, absenceReason: "EXEMPT", percentage: null };
    const { paper, exams } = weigh([entry("T1", 40, exempt), entry("T2", 60, present(80))]);
    assert.deepEqual([paper.mark.marksObtained, paper.passMarks], [80, 33]);
    assert.equal(exams[0].percentage, null);
  });

  it("is absent (exempt reason by default) when every exam is excluded", () => {
    const excused = { status: "ABSENT", counted: false, absenceReason: "MEDICAL" };
    assert.deepEqual(weigh([entry("T1", 40, excused), entry("T2", 60, excused)]).paper.mark, {
      isAbsent: true,
      absenceReason: "MEDICAL"
    });
    const exempt = { status: "EXEMPT", counted: false };
    assert.equal(weigh([entry("T1", 40, exempt)]).paper.mark.absenceReason, "EXEMPT");
  });

  it("has no mark while any exam is not recorded", () => {
    const { paper } = weigh([entry("T1", 40, present(50)), entry("T2", 60, { status: "NOT_RECORDED" })]);
    assert.deepEqual([paper.mark, paper.passMarks], [null, null]);
  });

  it("has no pass marks when the policy does not use paper pass marks", () => {
    const { paper } = weigh(
      [entry("T1", 40, present(50)), entry("T2", 60, present(80))],
      toConfig({ usePaperPassMarks: false })
    );
    assert.equal(paper.passMarks, null);
  });
});

describe("CGPA over a scheme's exams", () => {
  const exam = (...lines) => ({
    subjects: lines.map(([gradePoint, credits, counted = true]) => ({ gradePoint, credits, counted }))
  });

  it("is the credit-weighted mean of every exam's counted grade points", () => {
    /* (10x4 + 8x2) + (9x4 + 7x2) = 106 over 12 credits */
    const cgpa = cgpaOf(toConfig({ gradingMode: "GPA" }), [exam([10, 4], [8, 2]), exam([9, 4], [7, 2], [0, 3, false])]);
    assert.equal(cgpa, 8.83);
  });

  it("is null outside GPA mode or with no grade points", () => {
    assert.equal(cgpaOf(toConfig({}), [exam([10, 4])]), null);
    assert.equal(cgpaOf(toConfig({ gradingMode: "GPA" }), [exam([null, 4])]), null);
  });
});
