/* Publishing results, the pure parts: what "Changes since publishing" compares
   (resultDiff.service.js diffReports, B9), how many students a rank is out of and what
   families see of a card with marks pending (reportCard.service.js rankedIn, forFamilies, U18),
   and the report card's one-line result tile (reportCardFormat.service.js, P4).

     node --test test/unit/academics/result-publication.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isolateModules } from "./helpers/isolate.js";

const DIFF = "src/modules/academics/report-cards/services/resultDiff.service.js";
const CARDS = "src/modules/academics/report-cards/services/reportCard.service.js";
const FORMAT = "src/modules/academics/report-cards/services/reportCardFormat.service.js";
const load = isolateModules({
  files: {
    [DIFF]: [],
    [CARDS]: ["../../../../common/utils/collection.util.js"],
    [FORMAT]: ["./reportCard.service.js", "../../../../common/utils/format.util.js"]
  }
});
const { diffReports } = await load(DIFF);
const { forFamilies, rankedIn } = await load(CARDS);
const { reportCardValues } = await load(FORMAT);

const line = (code, marksObtained, extra = {}) => ({
  subject: { id: `sub-${code}`, subjectCode: code, subjectName: code },
  status: "PRESENT",
  marksObtained,
  maxMarks: 100,
  ...extra
});
const card = (extra = {}) => ({
  kind: "EXAM",
  display: { marks: true, grades: true, rankToStudents: true },
  result: "PASS",
  percentage: 70,
  grade: "B1",
  totalObtained: 140,
  totalMax: 200,
  rank: 2,
  sectionRanked: 4,
  sectionSize: 5,
  sectionAverage: 61.5,
  subjects: [line("ENG", 70), line("MAT", 70)],
  coScholastic: [],
  compartmentSubjects: [],
  ...extra
});

describe("changes since publishing", () => {
  it("counts a changed section average or maximum as a change (B9)", () => {
    assert.deepEqual(diffReports(card(), card({ sectionAverage: 63 })), [
      { field: "sectionAverage", published: 61.5, live: 63 }
    ]);
    assert.deepEqual(
      diffReports(card(), card({ totalMax: 300 })).map(c => c.field),
      ["totalMax"]
    );
    assert.deepEqual(
      diffReports(card(), card({ sectionRanked: 5 })).map(c => c.field),
      ["sectionRanked"]
    );
  });

  it("names the subject of a changed line", () => {
    const live = card({ subjects: [line("ENG", 70), line("MAT", 72, { maxMarks: 80 })] });
    assert.deepEqual(
      diffReports(card(), live).map(c => c.field),
      ["MAT.maxMarks", "MAT.marksObtained"]
    );
    assert.deepEqual(diffReports(card(), card()), []);
  });
});

describe("a card with marks pending", () => {
  it("is ranked out of the students ranked, not the whole section (U18)", () => {
    const rows = [{ rank: 1 }, { rank: 2 }, { rank: 2 }, { rank: 4 }, { rank: null }];
    assert.equal(rankedIn(rows, "rank"), 4);
    assert.equal(rankedIn([{ rank: null }], "rank"), null);
  });

  it("shows families no overall percentage or grade until every mark is in", () => {
    const pending = forFamilies(card({ result: "INCOMPLETE", rank: null, gpa: 7.2 }));
    assert.deepEqual([pending.percentage, pending.grade, pending.gpa], [null, null, null]);
    assert.equal(forFamilies(card()).percentage, 70);
  });

  it("keeps the report card's result to one word, with its reason on a second line (P4)", () => {
    const values = report => reportCardValues({ report, student: {}, school: {} }).report;
    const incomplete = values(card({ result: "INCOMPLETE" }));
    assert.deepEqual([incomplete.resultLabel, incomplete.resultNote], ["INCOMPLETE", "Marks pending"]);
    assert.equal(incomplete.result, "INCOMPLETE (marks pending)", "formats written for the old label still get it");
    const compartment = values(
      card({ result: "COMPARTMENT", compartmentSubjects: [{ id: "h", subjectName: "Hindi", subjectCode: "HIN" }] })
    );
    assert.deepEqual([compartment.resultLabel, compartment.resultNote], ["COMPARTMENT", "in Hindi"]);
    assert.deepEqual([values(card()).resultLabel, values(card()).resultNote], ["PASS", ""]);
    assert.deepEqual([values(card()).rank, values(card()).sectionRanked], ["2", "4"]);
  });

  it("prints a subject with marks pending as Pending, not Failed, even on a card frozen with passed: false", () => {
    const report = card({
      result: "INCOMPLETE",
      subjects: [
        line("ENG", 20, { passed: false }),
        line("MAT", null, { status: "NOT_RECORDED", passed: false }),
        line("SCI", null, { status: "NOT_RECORDED", passed: null })
      ]
    });
    const subjects = reportCardValues({ report, student: {}, school: {} }).report.subjects;
    assert.deepEqual(
      subjects.map(s => s.result),
      ["Failed", "Pending", "Pending"]
    );
  });

  it("prints the registered name with the middle name (AUD-138)", () => {
    const nameOf = student => reportCardValues({ report: card(), student, school: {} }).student.name;
    assert.equal(nameOf({ firstName: "Asha", middleName: "Devi", lastName: "Rao" }), "Asha Devi Rao");
    assert.equal(nameOf({ firstName: "Asha", middleName: null, lastName: "Rao" }), "Asha Rao");
  });
});
