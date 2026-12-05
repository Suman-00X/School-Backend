/* Per-school number sequences (common/sequences/sequence.service.js) against an in-memory
   counters table: numbers start at 1 and never repeat, schools and scopes are independent,
   ranges for bulk issuing, restarting a series, locking, and the zero-padding used in every
   human-readable code.

     node --test test/unit/common/sequences.test.js */
import "./offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  lockSequence,
  nextCode,
  nextSequence,
  pad,
  setSequence,
  takeSequenceRange
} from "../../../src/common/sequences/sequence.service.js";
import { fakeCounters } from "./fake-counters.js";

describe("pad", () => {
  it("pads with zeros to the width", () => {
    assert.equal(pad(7, 4), "0007");
    assert.equal(pad(42, 6), "000042");
    assert.equal(pad(0, 3), "000");
  });

  it("never truncates a number wider than the width (series grow past 9999)", () => {
    assert.equal(pad(10000, 4), "10000");
    assert.equal(pad(9999, 4), "9999");
  });

  it("takes numeric strings as they are", () => {
    assert.equal(pad("12", 4), "0012");
  });
});

describe("nextSequence", () => {
  it("starts at 1 and counts up", async () => {
    const { dbc } = fakeCounters();
    assert.deepEqual(
      [await nextSequence("t1", "ADMISSION-26", { dbc }), await nextSequence("t1", "ADMISSION-26", { dbc })],
      [1, 2]
    );
    assert.equal(await nextSequence("t1", "ADMISSION-26", { dbc }), 3);
  });

  it("keeps schools and scopes apart", async () => {
    const { dbc } = fakeCounters();
    await nextSequence("t1", "ADMISSION-26", { dbc });
    await nextSequence("t1", "ADMISSION-26", { dbc });
    assert.equal(await nextSequence("t2", "ADMISSION-26", { dbc }), 1);
    assert.equal(await nextSequence("t1", "ADMISSION-27", { dbc }), 1);
    assert.equal(await nextSequence("t1", "ADMISSION-26", { dbc }), 3);
  });

  it("inserts the school, scope and a first value of 1", async () => {
    const { dbc, log } = fakeCounters();
    await nextSequence("t1", "TEACHER-26", { dbc });
    assert.deepEqual(log[0], ["insert", { tenantId: "t1", scope: "TEACHER-26", seq: 1 }]);
  });
});

describe("takeSequenceRange", () => {
  it("returns the first of `count` new numbers on a fresh scope", async () => {
    const { dbc, seq } = fakeCounters();
    assert.equal(await takeSequenceRange("t1", "STUDENT-26-1", 40, { dbc }), 1);
    assert.equal(seq("t1", "STUDENT-26-1"), 40);
  });

  it("continues after numbers already taken, and nextSequence continues after the range", async () => {
    const { dbc } = fakeCounters();
    await nextSequence("t1", "S", { dbc });
    await nextSequence("t1", "S", { dbc });
    assert.equal(await takeSequenceRange("t1", "S", 3, { dbc }), 3); // 3, 4, 5
    assert.equal(await nextSequence("t1", "S", { dbc }), 6);
  });

  it("a range of one behaves like nextSequence", async () => {
    const { dbc } = fakeCounters();
    assert.equal(await takeSequenceRange("t1", "S", 1, { dbc }), 1);
    assert.equal(await takeSequenceRange("t1", "S", 1, { dbc }), 2);
  });
});

describe("setSequence / lockSequence", () => {
  it("restarts a series: the next number is value + 1 (carrying on after imported numbers)", async () => {
    const { dbc } = fakeCounters();
    await nextSequence("t1", "ADMISSION-SERIES", { dbc });
    await setSequence("t1", "ADMISSION-SERIES", 456, { dbc });
    assert.equal(await nextSequence("t1", "ADMISSION-SERIES", { dbc }), 457);
  });

  it("can move a series backwards (the caller guards against reissuing numbers)", async () => {
    const { dbc } = fakeCounters();
    await setSequence("t1", "S", 100, { dbc });
    await setSequence("t1", "S", 10, { dbc });
    assert.equal(await nextSequence("t1", "S", { dbc }), 11);
  });

  it("lockSequence reads the last number taken (0 for a new scope) with FOR UPDATE", async () => {
    const counters = fakeCounters();
    counters.willLock("t1", "S");
    assert.equal(await lockSequence("t1", "S", { dbc: counters.dbc }), 0);
    await nextSequence("t1", "S", { dbc: counters.dbc });
    await nextSequence("t1", "S", { dbc: counters.dbc });
    assert.equal(await lockSequence("t1", "S", { dbc: counters.dbc }), 2);
    assert.deepEqual(
      counters.log.filter(([kind]) => kind === "lock"),
      [
        ["lock", "update"],
        ["lock", "update"]
      ]
    );
  });

  it("locking does not take a number", async () => {
    const counters = fakeCounters();
    counters.willLock("t1", "S");
    await lockSequence("t1", "S", { dbc: counters.dbc });
    assert.equal(await nextSequence("t1", "S", { dbc: counters.dbc }), 1);
  });
});

describe("nextCode", () => {
  it("formats the next number with the caller's template", async () => {
    const { dbc } = fakeCounters();
    const format = n => `TCHR26-${pad(n, 6)}`;
    assert.equal(await nextCode("t1", "TEACHER-26", format, { dbc }), "TCHR26-000001");
    assert.equal(await nextCode("t1", "TEACHER-26", format, { dbc }), "TCHR26-000002");
  });
});
