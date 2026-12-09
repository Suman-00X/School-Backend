/* Fee arithmetic in paise (finance/shared/utils/invoiceMath.util.js): splitting annual fees
   over installment plans (the last installment takes the remainder), stacking PERCENT and
   FIXED concessions (never more than the fee), the lines each installment invoice gets
   (gross = concession + net, and the year adds up exactly), and invoice status from the
   amount paid.

     node --test test/unit/finance/invoice-math.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  annualFees,
  installmentLines,
  splitByShares,
  statusFor
} from "../../../src/modules/finance/shared/utils/invoiceMath.util.js";

const QUARTERS = [25, 25, 25, 25];
const THIRDS = [33.33, 33.33, 33.34];
const total = values => values.reduce((a, b) => a + b, 0);
const percent = (id, value, feeHeadIds) => ({ id, name: id, concessionType: "PERCENT", value, feeHeadIds });
const fixed = (id, value, feeHeadIds) => ({ id, name: id, concessionType: "FIXED", value, feeHeadIds });
const takenBy = row => Object.fromEntries(row.allocations.map(a => [a.concession.id, a.minor]));

describe("splitByShares", () => {
  it("splits ₹1,000 in thirds as 333.30 / 333.30 / 333.40", () => {
    assert.deepEqual(splitByShares(100000, THIRDS), [33330, 33330, 33340]);
  });

  it("gives the odd paisa of a quarterly split to the last installment", () => {
    assert.deepEqual(splitByShares(100001, QUARTERS), [25000, 25000, 25000, 25001]);
  });

  it("splits unequal shares (40/30/30 of ₹45,000)", () => {
    assert.deepEqual(splitByShares(4500000, [40, 30, 30]), [1800000, 1350000, 1350000]);
  });

  it("rounds every installment but the last down, even for tiny amounts", () => {
    assert.deepEqual(splitByShares(99, THIRDS), [32, 32, 35]);
    assert.deepEqual(splitByShares(1, [50, 50]), [0, 1]);
    assert.deepEqual(splitByShares(0, THIRDS), [0, 0, 0]);
  });

  it("returns the whole amount for a single-installment plan (and for no shares)", () => {
    assert.deepEqual(splitByShares(1234567, [100]), [1234567]);
    assert.deepEqual(splitByShares(500, []), [500]);
  });

  it("always adds up exactly and never goes negative", () => {
    const plans = [
      QUARTERS,
      THIRDS,
      [40, 30, 30],
      [8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.33, 8.37]
    ];
    for (const shares of plans) {
      for (const minor of [1, 7, 99, 100, 12345, 999999, 4500001, 123456789]) {
        const parts = splitByShares(minor, shares);
        assert.equal(parts.length, shares.length);
        assert.equal(total(parts), minor, `${minor} over ${shares}`);
        assert.ok(parts.every(p => Number.isInteger(p) && p >= 0));
      }
    }
  });

  /* Plans are validated to add up to 100% when saved (installmentPlan.service) */
  it("lets the last installment absorb shares that do not add up to 100 (current behaviour)", () => {
    assert.deepEqual(splitByShares(1000, [50, 40]), [500, 500]);
    assert.deepEqual(splitByShares(1000, [60, 60, 10]), [600, 600, -200]);
  });
});

describe("annualFees", () => {
  const items = [
    { feeHeadId: "tuition", amount: 40000 },
    { feeHeadId: "library", amount: 10000 }
  ];

  it("returns gross paise with no allocations when there are no concessions", () => {
    assert.deepEqual(annualFees(items, []), [
      { feeHeadId: "tuition", grossMinor: 4000000, allocations: [] },
      { feeHeadId: "library", grossMinor: 1000000, allocations: [] }
    ]);
  });

  it("takes a PERCENT concession from every item when it names no fee heads", () => {
    const rows = annualFees(items, [percent("merit", 10)]);
    assert.deepEqual(rows.map(takenBy), [{ merit: 400000 }, { merit: 100000 }]);
    assert.deepEqual(annualFees(items, [percent("merit", 10, [])]).map(takenBy), rows.map(takenBy));
  });

  it("limits a concession to its fee heads", () => {
    const rows = annualFees(items, [percent("sibling", 25, ["tuition"])]);
    assert.deepEqual(rows.map(takenBy), [{ sibling: 1000000 }, {}]);
  });

  it("stacks percentages on the gross: 10% + 20% is 30%, not 28%", () => {
    const [row] = annualFees([{ feeHeadId: "tuition", amount: 50000 }], [percent("a", 10), percent("b", 20)]);
    assert.deepEqual(takenBy(row), { a: 500000, b: 1000000 });
  });

  it("never takes more than the item: 60% + 50% leaves the second with 40%", () => {
    const [row] = annualFees([{ feeHeadId: "tuition", amount: 20000 }], [percent("a", 60), percent("b", 50)]);
    assert.deepEqual(takenBy(row), { a: 1200000, b: 800000 });
  });

  it("drops a concession that finds nothing left", () => {
    const [row] = annualFees([{ feeHeadId: "tuition", amount: 20000 }], [percent("a", 100), percent("b", 10)]);
    assert.deepEqual(takenBy(row), { a: 2000000 });
  });

  it("rounds a percentage to the nearest paisa, half up", () => {
    assert.deepEqual(takenBy(annualFees([{ feeHeadId: "t", amount: 1000.01 }], [percent("p", 33.33)])[0]), {
      p: 33330
    });
    assert.deepEqual(takenBy(annualFees([{ feeHeadId: "t", amount: 0.04 }], [percent("p", 12.5)])[0]), { p: 1 });
  });

  it("accepts values as numeric strings from the database", () => {
    const [row] = annualFees([{ feeHeadId: "t", amount: "45000.00" }], [percent("p", "7.50"), fixed("f", "1000.00")]);
    assert.deepEqual(takenBy(row), { p: 337500, f: 100000 });
  });

  it("splits a FIXED concession by what is left after the percentages", () => {
    const rows = annualFees(items, [percent("staff", 10, ["tuition"]), fixed("aid", 4600)]);
    assert.deepEqual(rows.map(takenBy), [{ staff: 400000, aid: 360000 }, { aid: 100000 }]);
  });

  it("applies PERCENT concessions first whatever their order", () => {
    const a = annualFees(items, [fixed("aid", 4600), percent("staff", 10, ["tuition"])]);
    const b = annualFees(items, [percent("staff", 10, ["tuition"]), fixed("aid", 4600)]);
    assert.deepEqual(a.map(takenBy), b.map(takenBy));
  });

  it("gives the rounding remainder of a FIXED split to the last item", () => {
    const three = [1, 2, 3].map(n => ({ feeHeadId: `h${n}`, amount: 1000 }));
    const rows = annualFees(three, [fixed("aid", 1000)]);
    assert.deepEqual(rows.map(takenBy), [{ aid: 33333 }, { aid: 33333 }, { aid: 33334 }]);
  });

  it("caps a FIXED concession at the fees left (not below zero)", () => {
    const rows = annualFees(items, [fixed("scholarship", 75000)]);
    assert.deepEqual(rows.map(takenBy), [{ scholarship: 4000000 }, { scholarship: 1000000 }]);
  });

  it("splits a FIXED concession only over its fee heads with something left", () => {
    const fees = [...items, { feeHeadId: "lab", amount: 5000 }];
    const rows = annualFees(fees, [percent("full", 100, ["tuition"]), fixed("aid", 3000, ["tuition", "lab"])]);
    assert.deepEqual(rows.map(takenBy), [{ full: 4000000 }, {}, { aid: 300000 }]);
  });

  it("skips a FIXED concession when its fee heads are fully covered", () => {
    const rows = annualFees(items, [percent("full", 100, ["library"]), fixed("aid", 500, ["library"])]);
    assert.deepEqual(rows.map(takenBy), [{}, { full: 1000000 }]);
  });

  it("stacks FIXED concessions in order", () => {
    const [row] = annualFees([{ feeHeadId: "t", amount: 10000 }], [fixed("a", 6000), fixed("b", 6000)]);
    assert.deepEqual(takenBy(row), { a: 600000, b: 400000 });
  });

  /* Every share is floored and the remainder goes on the last item; when the last item has
     too little left for it, the rest goes on the items before it (it used to be trimmed and
     lost: ₹999.99 off fees of ₹1,000 gave ₹999.98, AR-INT3-1) */
  it("takes a FIXED concession to the paisa when the remainder overflows the last item", () => {
    const fees = [
      { feeHeadId: "a", amount: 333.33 },
      { feeHeadId: "b", amount: 333.33 },
      { feeHeadId: "c", amount: 333.34 }
    ];
    const rows = annualFees(fees, [fixed("aid", 999.99)]);
    assert.deepEqual(rows.map(takenBy), [{ aid: 33332 }, { aid: 33333 }, { aid: 33334 }]);
    assert.equal(total(rows.map(r => r.allocations[0].minor)), 99999);
  });

  it("never loses paise on FIXED concessions over many small items", () => {
    const fees = Array.from({ length: 7 }, (_, i) => ({ feeHeadId: `h${i}`, amount: 142.86 + i * 0.01 }));
    for (const value of [999.99, 1000.07, 777.77, 0.05, 1.01]) {
      const rows = annualFees(fees, [fixed("aid", value)]);
      const taken = total(rows.flatMap(r => r.allocations.map(a => a.minor)));
      assert.equal(taken, Math.min(Math.round(value * 100), total(rows.map(r => r.grossMinor))), `₹${value}`);
      for (const row of rows) assert.ok(total(row.allocations.map(a => a.minor)) <= row.grossMinor);
    }
  });
});

describe("installmentLines", () => {
  it("splits ₹45,000 tuition with a 10% merit concession over four quarters", () => {
    const merit = percent("merit", 10);
    const annual = annualFees([{ feeHeadId: "tuition", amount: 45000 }], [merit]);
    for (const index of [0, 1, 2, 3]) {
      assert.deepEqual(installmentLines(annual, QUARTERS, index), [
        {
          feeHeadId: "tuition",
          amount: 11250,
          discount: 1125,
          netAmount: 10125,
          concessions: [{ concession: merit, amount: 1125 }]
        }
      ]);
    }
  });

  it("puts the remainder paise of net and concession in the last installment", () => {
    const aid = fixed("aid", 1000);
    const annual = annualFees([{ feeHeadId: "tuition", amount: 10000 }], [aid]);
    const lines = [0, 1, 2].map(i => installmentLines(annual, THIRDS, i)[0]);
    assert.deepEqual(
      lines.map(l => [l.amount, l.discount, l.netAmount]),
      [
        [3333, 333.3, 2999.7],
        [3333, 333.3, 2999.7],
        [3334, 333.4, 3000.6]
      ]
    );
  });

  it("keeps gross = concessions + net on each line and adds up to the year exactly", () => {
    const fees = [
      { feeHeadId: "tuition", amount: 48333.33 },
      { feeHeadId: "computer", amount: 3999.99 },
      { feeHeadId: "sports", amount: 1250 }
    ];
    const concessions = [percent("sibling", 15, ["tuition"]), percent("merit", 7.5), fixed("aid", 2777.77)];
    const annual = annualFees(fees, concessions);
    for (const shares of [QUARTERS, THIRDS, [40, 30, 30], [100]]) {
      const lines = shares.map((_, i) => installmentLines(annual, shares, i)).flat();
      for (const line of lines) {
        assert.equal(Math.round(line.amount * 100), Math.round((line.discount + line.netAmount) * 100));
        assert.equal(Math.round(line.discount * 100), total(line.concessions.map(c => Math.round(c.amount * 100))));
      }
      annual.forEach(row => {
        const mine = lines.filter(l => l.feeHeadId === row.feeHeadId);
        assert.equal(total(mine.map(l => Math.round(l.amount * 100))), row.grossMinor, `${row.feeHeadId} ${shares}`);
        assert.equal(
          total(mine.map(l => Math.round(l.discount * 100))),
          total(row.allocations.map(a => a.minor)),
          `${row.feeHeadId} ${shares}`
        );
      });
    }
  });

  it("leaves out a concession that rounds to nothing in an installment", () => {
    const tiny = fixed("tiny", 0.01);
    const annual = annualFees([{ feeHeadId: "t", amount: 100 }], [tiny]);
    assert.deepEqual(installmentLines(annual, [50, 50], 0)[0], {
      feeHeadId: "t",
      amount: 50,
      discount: 0,
      netAmount: 50,
      concessions: []
    });
    assert.deepEqual(installmentLines(annual, [50, 50], 1)[0].concessions, [{ concession: tiny, amount: 0.01 }]);
  });

  it("bills nothing net on a fully concessioned item but still shows its gross", () => {
    const free = percent("free", 100);
    const annual = annualFees([{ feeHeadId: "t", amount: 12000 }], [free]);
    assert.deepEqual(installmentLines(annual, QUARTERS, 2)[0], {
      feeHeadId: "t",
      amount: 3000,
      discount: 3000,
      netAmount: 0,
      concessions: [{ concession: free, amount: 3000 }]
    });
  });

  it("keeps each installment's gross to the structure's split when concessions change mid-year (AUD-139)", () => {
    const fees = [{ feeHeadId: "tuition", amount: 11000.01 }];
    const before = annualFees(fees, [percent("merit", 12.5)]);
    const after = annualFees(fees, [percent("merit", 12.5), fixed("aid", 777.77), percent("sibling", 3.33)]);
    for (const shares of [QUARTERS, THIRDS, [40, 30, 30]]) {
      /* the first installment billed before the change, the rest after it */
      const lines = shares.map((_, i) => installmentLines(i === 0 ? before : after, shares, i)[0]);
      assert.equal(total(lines.map(l => Math.round(l.amount * 100))), 1100001, `${shares}`);
      assert.deepEqual(
        lines.map(l => Math.round(l.amount * 100)),
        splitByShares(1100001, shares),
        "the gross follows the plan's shares alone"
      );
    }
  });

  it("never bills a negative net when several concessions cover an item", () => {
    const concessions = [fixed("a", 0.01), fixed("b", 0.01), fixed("c", 0.01)];
    const annual = annualFees([{ feeHeadId: "t", amount: 0.03 }], concessions);
    const lines = [0, 1].map(i => installmentLines(annual, [50, 50], i)[0]);
    assert.deepEqual(
      lines.map(l => [l.amount, l.discount, l.netAmount]),
      [
        [0.01, 0.01, 0],
        [0.02, 0.02, 0]
      ]
    );
  });

  it("returns one line per fee head in the structure's order", () => {
    const annual = annualFees(
      [
        { feeHeadId: "tuition", amount: 1000 },
        { feeHeadId: "exam", amount: 200 }
      ],
      []
    );
    assert.deepEqual(
      installmentLines(annual, [50, 50], 0).map(l => [l.feeHeadId, l.amount]),
      [
        ["tuition", 500],
        ["exam", 100]
      ]
    );
  });
});

describe("statusFor", () => {
  it("is ISSUED with nothing paid", () => {
    assert.equal(statusFor(12500, 0), "ISSUED");
    assert.equal(statusFor("12500.00", null), "ISSUED");
  });

  it("is PARTIALLY_PAID short of the total, even by a paisa", () => {
    assert.equal(statusFor(12500, 0.01), "PARTIALLY_PAID");
    assert.equal(statusFor("1000.00", "999.99"), "PARTIALLY_PAID");
  });

  it("is PAID at or above the total", () => {
    assert.equal(statusFor(12500, 12500), "PAID");
    assert.equal(statusFor(12500, 13000), "PAID");
  });

  it("compares in paise, ignoring float noise", () => {
    assert.equal(statusFor(0.3, 0.1 + 0.2), "PAID");
  });

  it("is PAID for a fully concessioned (zero-total) invoice", () => {
    assert.equal(statusFor(0, 0), "PAID");
  });
});
