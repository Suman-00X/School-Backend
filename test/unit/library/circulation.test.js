/* Library circulation money (library/shared/utils/circulation.util.js): late fines with grace
   days and caps, the cap chosen at issue (copy price vs the rule's maximum), lost-copy
   charges, settling new charges against what was paid and waived (waivers released first,
   then library credit), and what is still owed.

     node --test test/unit/library/circulation.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { amountText, fullName, plural } from "../../../src/common/utils/format.util.js";
import {
  fineCapFor,
  itemTypeOf,
  lateFineFor,
  lostChargeFor,
  outstandingOf,
  settle
} from "../../../src/modules/library/shared/utils/circulation.util.js";

const loan = (overrides = {}) => ({
  lateFine: 0,
  lostCharge: 0,
  damageCharge: 0,
  finePaid: 0,
  fineWaived: 0,
  fineCredited: 0,
  ...overrides
});

describe("library: late fines", () => {
  const terms = { finePerDay: 2.5, fineGraceDays: 2, fineCap: null };

  it("charges per day after the grace days", () => {
    assert.equal(lateFineFor(terms, 0), 0);
    assert.equal(lateFineFor(terms, 2), 0, "within grace");
    assert.equal(lateFineFor(terms, 3), 2.5);
    assert.equal(lateFineFor(terms, 12), 25);
  });

  it("never charges for a book returned early (negative late days)", () => {
    assert.equal(lateFineFor(terms, -5), 0);
  });

  it("stops at the cap, including a cap of zero", () => {
    assert.equal(lateFineFor({ ...terms, fineCap: 20 }, 100), 20);
    assert.equal(lateFineFor({ ...terms, fineCap: 20 }, 5), 7.5);
    assert.equal(lateFineFor({ ...terms, fineCap: 0 }, 100), 0);
    assert.equal(lateFineFor({ ...terms, fineCap: undefined }, 102), 250, "no cap");
  });

  it("works in paise (1.10 a day for 3 days is 3.30)", () => {
    assert.equal(lateFineFor({ finePerDay: 1.1, fineGraceDays: 0, fineCap: null }, 3), 3.3);
  });
});

describe("library: the fine cap at issue", () => {
  it("takes the lower of the copy's price and the rule's maximum", () => {
    assert.equal(fineCapFor({ capFineAtPrice: true }, { maxFine: 500 }, 350.5), 350.5);
    assert.equal(fineCapFor({ capFineAtPrice: true }, { maxFine: 100 }, 350.5), 100);
  });

  it("ignores the price unless the policy caps at it", () => {
    assert.equal(fineCapFor({ capFineAtPrice: false }, { maxFine: 500 }, 50), 500);
  });

  it("has no cap when neither applies, and ignores a copy without a price", () => {
    assert.equal(fineCapFor({ capFineAtPrice: false }, { maxFine: null }, 50), null);
    assert.equal(fineCapFor({ capFineAtPrice: true }, { maxFine: null }, null), null);
    assert.equal(fineCapFor({ capFineAtPrice: true }, { maxFine: 80 }, undefined), 80);
  });
});

describe("library: lost copies", () => {
  const policy = { lostProcessingFee: 50, lostMinimumCharge: 200 };

  it("charges the price plus the processing fee", () => {
    assert.equal(lostChargeFor(policy, 499.99), 549.99);
  });

  it("charges at least the minimum", () => {
    assert.equal(lostChargeFor(policy, 120), 200);
    assert.equal(lostChargeFor(policy, null), 200);
  });
});

describe("library: settling new charges on a loan", () => {
  it("records the charges when nothing was paid or waived", () => {
    const result = settle(loan(), { lateFine: 30, lostCharge: 0, damageCharge: 0 });
    assert.equal(result.credit, 0);
    assert.deepEqual(result.changes, {
      lateFine: 30,
      lostCharge: 0,
      damageCharge: 0,
      fineWaived: 0,
      fineCredited: 0
    });
  });

  it("releases a waiver before crediting anything when charges drop", () => {
    /* Paid 20, waived 30 of a fine now reassessed at 25: 25 excess, all from the waiver */
    const result = settle(loan({ lateFine: 50, finePaid: 20, fineWaived: 30 }), {
      lateFine: 25,
      lostCharge: 0,
      damageCharge: 0
    });
    assert.equal(result.changes.fineWaived, 5);
    assert.equal(result.credit, 0);
  });

  it("turns paid money beyond the new charges into library credit", () => {
    /* A lost book (charged 549.99, paid in full) is found: the charge is reversed */
    const result = settle(loan({ lostCharge: 549.99, finePaid: 549.99 }), {
      lateFine: 10,
      lostCharge: 0,
      damageCharge: 0
    });
    assert.equal(result.credit, 539.99);
    assert.equal(result.changes.fineCredited, 539.99);
  });

  it("counts earlier credit as already returned", () => {
    const result = settle(loan({ finePaid: 100, fineCredited: 40 }), { lateFine: 60, lostCharge: 0, damageCharge: 0 });
    assert.equal(result.credit, 0);
    assert.equal(result.changes.fineCredited, 40);
  });

  it("adds up fine, lost and damage charges together", () => {
    const result = settle(loan({ finePaid: 100 }), { lateFine: 10.1, lostCharge: 20.2, damageCharge: 30.3 });
    assert.equal(result.credit, 39.4);
  });
});

describe("library: what is still owed", () => {
  it("is the charges less paid and waived, plus what was handed back as credit", () => {
    assert.equal(outstandingOf(loan({ lateFine: 30, damageCharge: 70.5, finePaid: 50, fineWaived: 10 })), 40.5);
    assert.equal(outstandingOf(loan({ lateFine: 10, finePaid: 549.99, fineCredited: 539.99 })), 0);
    assert.equal(outstandingOf(loan()), 0);
  });
});

describe("library: small helpers", () => {
  it("lets a copy override its book's item type", () => {
    assert.equal(itemTypeOf({ itemType: "REFERENCE" }, { itemType: "BOOK" }), "REFERENCE");
    assert.equal(itemTypeOf({ itemType: null }, { itemType: "BOOK" }), "BOOK");
  });

  /* the library's name, amount and count helpers are the common ones since AR-CQS-2 */
  it("writes names, amounts and counts for messages", () => {
    assert.equal(fullName({ firstName: "Asha", lastName: "Rao" }), "Asha Rao");
    assert.equal(fullName({ firstName: "Asha" }), "Asha");
    assert.equal(fullName(null), "");
    assert.equal(amountText(12), "12.00");
    assert.equal(amountText(null), "0.00");
    assert.equal(plural(1, "book"), "1 book");
    assert.equal(plural(3, "book"), "3 books");
    assert.equal(plural(2, "copy", "copies"), "2 copies");
  });
});
