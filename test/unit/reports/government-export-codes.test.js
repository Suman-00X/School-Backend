/* UDISE+ codes of a student's social category and religion (AUD-143): a stored code maps
   directly; free text saved before the coded lists is read by pattern and flagged.

     node --test test/unit/reports/government-export-codes.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  categoryCode,
  minorityCode,
  uncoded
} from "../../../src/modules/reports/government-exports/utils/governmentExportFields.util.js";
import { RELIGIONS, SOCIAL_CATEGORIES } from "../../../src/modules/users/shared/constants/user.constants.js";

describe("government export: social category and minority group codes (AUD-143)", () => {
  it("maps every stored code directly", () => {
    assert.deepEqual(
      Object.keys(SOCIAL_CATEGORIES).map(category => categoryCode({ category })),
      [1, 2, 3, 4]
    );
    assert.deepEqual(
      Object.keys(RELIGIONS).map(religion => minorityCode({ religion })),
      [7, 1, 2, 3, 4, 5, 6, 7]
    );
    assert.deepEqual(uncoded({ category: "OBC", religion: "JAIN" }), []);
  });

  it("reads old free text by pattern and flags it", () => {
    const old = { category: "BC-A", religion: "Zoroastrian" };
    assert.equal(categoryCode(old), 4);
    assert.equal(minorityCode(old), 5);
    assert.deepEqual(uncoded(old), [
      `Social category "BC-A" is old free text, read as code 4: pick it from the list on the student's profile`,
      `Religion "Zoroastrian" is old free text, read as minority group 5: pick it from the list on the student's profile`
    ]);
  });

  it("still names old text with no code", () => {
    assert.equal(categoryCode({ category: "Unknown" }), null);
    assert.deepEqual(uncoded({ category: "Unknown" }), [`Social category "Unknown" has no UDISE+ code`]);
    assert.equal(categoryCode({ category: null }), null);
    assert.equal(minorityCode({ religion: "" }), null);
  });
});
