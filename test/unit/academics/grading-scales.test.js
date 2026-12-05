/* Grade lookup and rounding: gradingService.gradeFor at the band boundaries of the CBSE
   9-point scale (A1..E2, 33% to pass), the top band holding 100%, lowestPassingPercent and
   bandForGrade; roundTo in each policy mode; and every ready-made template tiling 0-100.

     node --test test/unit/academics/grading-scales.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GRADE_SCALE_TEMPLATES } from "../../../src/modules/academics/shared/constants/gradeScaleTemplates.constants.js";
import { roundTo } from "../../../src/modules/academics/shared/utils/rounding.util.js";
import { CBSE, CO_SCHOLASTIC, GRADING_FILES, GRADING_SERVICE, scaleOf } from "./helpers/fixtures.js";
import { isolateModules } from "./helpers/isolate.js";

const load = isolateModules({ files: GRADING_FILES });
const { gradingService } = await load(GRADING_SERVICE);
const gradeOf = (scale, percentage) => gradingService.gradeFor(scale, percentage)?.grade ?? null;

describe("gradeFor on the CBSE 9-point scale", () => {
  it("puts each boundary in the band that starts there ([min, max))", () => {
    const cases = [
      [91, "A1"],
      [90.99, "A2"],
      [81, "A2"],
      [80.99, "B1"],
      [71, "B1"],
      [61, "B2"],
      [51, "C1"],
      [41, "C2"],
      [40.99, "D"],
      [33, "D"],
      [32.99, "E1"],
      [21, "E1"],
      [20.99, "E2"],
      [0, "E2"]
    ];
    for (const [percentage, grade] of cases) assert.equal(gradeOf(CBSE, percentage), grade, `${percentage}%`);
  });

  it("gives A1 at exactly 100% (the top band includes its maximum)", () => {
    assert.deepEqual(gradingService.gradeFor(CBSE, 100), {
      grade: "A1",
      gradePoint: 10,
      remark: "Outstanding",
      isPassing: true
    });
  });

  it("marks D as the lowest passing grade and E1/E2 as failing", () => {
    assert.equal(gradingService.gradeFor(CBSE, 33).isPassing, true);
    assert.equal(gradingService.gradeFor(CBSE, 32.99).isPassing, false);
    assert.equal(gradingService.gradeFor(CBSE, 10).gradePoint, 0);
  });

  it("looks the band up on the exact percentage, so 32.997% is below 33% (E1, failing)", () => {
    /* 98.99 of 300 is 32.9966...%: below 33%, as the result engine's pass rule says */
    assert.equal(gradeOf(CBSE, (98.99 / 300) * 100), "E1");
    assert.equal(gradingService.gradeFor(CBSE, 32.997).isPassing, false);
    assert.equal(gradeOf(CBSE, 32.994), "E1");
    assert.equal(gradeOf(CBSE, 90.995), "A2");
  });

  it("ignores binary-float noise at a boundary (26.4 of 80 is 33%: D)", () => {
    assert.ok((26.4 / 80) * 100 < 33);
    assert.equal(gradeOf(CBSE, (26.4 / 80) * 100), "D");
    assert.equal(gradeOf(CBSE, 100.00000000000001), "A1");
  });

  it("returns null with no scale, no percentage, or a percentage outside every band", () => {
    assert.equal(gradingService.gradeFor(null, 50), null);
    assert.equal(gradingService.gradeFor(CBSE, null), null);
    assert.equal(gradingService.gradeFor(CBSE, undefined), null);
    assert.equal(gradingService.gradeFor(CBSE, 100.5), null);
    assert.equal(gradingService.gradeFor(CBSE, -1), null);
  });

  it("grades co-scholastic areas A (75+), B (50-75), C (below 50)", () => {
    assert.deepEqual(
      [75, 74.99, 50, 49.99, 100].map(p => gradeOf(CO_SCHOLASTIC, p)),
      ["A", "B", "B", "C", "A"]
    );
  });
});

describe("lowestPassingPercent", () => {
  it("is 33 on the CBSE scale and 40 on the 10-point CGPA scale", () => {
    assert.equal(gradingService.lowestPassingPercent(CBSE), 33);
    assert.equal(gradingService.lowestPassingPercent(scaleOf("UGC_10_POINT")), 40);
  });

  it("is null when every band passes, or with no scale", () => {
    assert.equal(gradingService.lowestPassingPercent(CO_SCHOLASTIC), null);
    assert.equal(gradingService.lowestPassingPercent(null), null);
  });

  it("is 100 when no band passes at all", () => {
    const failing = { bands: CBSE.bands.map(band => ({ ...band, isPassing: false })) };
    assert.equal(gradingService.lowestPassingPercent(failing), 100);
  });
});

describe("bandForGrade", () => {
  it("finds a band by grade, ignoring case", () => {
    assert.equal(gradingService.bandForGrade(CBSE, "b2").remark, "Good");
    assert.equal(gradingService.bandForGrade(CO_SCHOLASTIC, "A").minPercent, 75);
  });

  it("returns null for an unknown grade, no grade or no scale", () => {
    assert.equal(gradingService.bandForGrade(CBSE, "A3"), null);
    assert.equal(gradingService.bandForGrade(CBSE, null), null);
    assert.equal(gradingService.bandForGrade(null, "A1"), null);
  });
});

describe("ready-made grade scale templates", () => {
  it("each tiles 0-100 with no gap or overlap", () => {
    for (const [key, template] of Object.entries(GRADE_SCALE_TEMPLATES)) {
      const bands = [...template.bands].sort((a, b) => a.minPercent - b.minPercent);
      assert.equal(bands[0].minPercent, 0, key);
      assert.equal(bands.at(-1).maxPercent, 100, key);
      for (let i = 1; i < bands.length; i++) assert.equal(bands[i].minPercent, bands[i - 1].maxPercent, key);
    }
  });

  it("CBSE 9-point has nine grades A1..E2 with points 10 down to 4, then 0", () => {
    const { bands } = GRADE_SCALE_TEMPLATES.CBSE_9_POINT;
    assert.deepEqual(
      bands.map(b => b.grade),
      ["A1", "A2", "B1", "B2", "C1", "C2", "D", "E1", "E2"]
    );
    assert.deepEqual(
      bands.map(b => b.gradePoint),
      [10, 9, 8, 7, 6, 5, 4, 0, 0]
    );
  });
});

describe("roundTo", () => {
  it("rounds half up by default, and cleans float noise first (1.005 -> 1.01)", () => {
    assert.equal(roundTo(2.345, 2), 2.35);
    assert.equal(roundTo(1.005, 2), 1.01);
    assert.equal(roundTo(66.666666, 2), 66.67);
    assert.equal(roundTo(32.995, 2), 33);
  });

  it("supports HALF_EVEN, UP and DOWN", () => {
    assert.equal(roundTo(2.345, 2, "HALF_EVEN"), 2.34);
    assert.equal(roundTo(2.355, 2, "HALF_EVEN"), 2.36);
    assert.equal(roundTo(2.341, 2, "UP"), 2.35);
    assert.equal(roundTo(2.349, 2, "DOWN"), 2.34);
    assert.equal(roundTo(74.99, 0, "DOWN"), 74);
  });

  it("rounds negatives by magnitude", () => {
    assert.equal(roundTo(-2.345, 2), -2.35);
    assert.equal(roundTo(-2.349, 2, "DOWN"), -2.34);
  });

  it("supports other decimal counts and passes null/undefined/NaN through as null", () => {
    assert.equal(roundTo(87.456, 1), 87.5);
    assert.equal(roundTo(87.5, 0), 88);
    assert.equal(roundTo(null), null);
    assert.equal(roundTo(undefined), null);
    assert.equal(roundTo(NaN), null);
  });
});
