/* Data migration 0003 (AR-W3M-1, AUD-143): free-text social category and religion -> codes,
   by the government export's pattern tables.

     node --test test/unit/scripts/coded-student-values.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { categoryCodeOf, religionCodeOf } from "../../../scripts/lib/codedStudentValues.js";

describe("data migration 0003: free text to codes", () => {
  it("maps a category by code, label or the export's patterns", () => {
    const cases = {
      OBC: "OBC",
      obc: "OBC",
      "O.B.C.": "OBC",
      "OBC-A": "OBC",
      "BC-B": "OBC",
      MBC: "OBC",
      General: "GENERAL",
      gen: "GENERAL",
      EWS: "GENERAL",
      "Open category": null,
      "S.C.": "SC",
      st: "ST",
      Unreserved: "GENERAL",
      "Not known": null,
      "": null,
      "  ": null
    };
    for (const [text, code] of Object.entries(cases)) assert.equal(categoryCodeOf(text), code, text);
    assert.equal(categoryCodeOf(null), null);
  });

  it("maps a religion by code, label, the minority patterns or /^HINDU/", () => {
    const cases = {
      HINDU: "HINDU",
      " hindu ": "HINDU",
      Hinduism: "HINDU",
      Islam: "MUSLIM",
      muslim: "MUSLIM",
      Christianity: "CHRISTIAN",
      "Roman Catholic": null,
      Sikhism: "SIKH",
      "Neo-Buddhist": "BUDDHIST",
      Zoroastrian: "PARSI",
      Jainism: "JAIN",
      Other: "OTHER",
      Atheist: null
    };
    for (const [text, code] of Object.entries(cases)) assert.equal(religionCodeOf(text), code, text);
  });
});
