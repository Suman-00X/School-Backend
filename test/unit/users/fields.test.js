/* Field handling for people records: need-to-know field groups (users/shared/utils/
   fields.util.js), the account summary (user.constants.js), encryption of government ids,
   category, religion and parent income at rest (sensitiveFields.util.js, with keys derived
   from the dummy test secret), and the LIKE pattern for ?search= (search.util.js).

     node --test test/unit/users/fields.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isEncrypted } from "../../../src/common/crypto/fieldEncryption.js";
import { toUserSummary } from "../../../src/modules/users/shared/constants/user.constants.js";
import {
  CONTACT_FIELDS,
  omitFields,
  viewConflict,
  withoutContact
} from "../../../src/modules/users/shared/utils/fields.util.js";
import { containsPattern } from "../../../src/modules/users/shared/utils/search.util.js";
import {
  identifierDigest,
  openParent,
  openStudent,
  sealParent,
  sealStudent
} from "../../../src/modules/users/shared/utils/sensitiveFields.util.js";

describe("field groups (fields.util.js)", () => {
  it("omitFields drops the keys entirely (absent, not blanked)", () => {
    const row = { id: "u1", email: "a@b.in", phone: "+919876543210", firstName: "Asha" };
    const out = omitFields(row, ["email", "phone"]);
    assert.deepEqual(out, { id: "u1", firstName: "Asha" });
    assert.equal("email" in out, false);
    assert.equal(row.email, "a@b.in"); // the original is untouched
  });

  it("omitFields passes null and undefined through", () => {
    assert.equal(omitFields(null, ["email"]), null);
    assert.equal(omitFields(undefined, ["email"]), undefined);
  });

  it("withoutContact removes email, phone and username from the embedded account only", () => {
    assert.deepEqual(CONTACT_FIELDS, ["email", "phone", "username"]);
    const profile = {
      id: "s1",
      phone: "kept: a profile column",
      user: { id: "u1", firstName: "Asha", email: "a@b.in", phone: "1", username: "asha" }
    };
    assert.deepEqual(withoutContact(profile), {
      id: "s1",
      phone: "kept: a profile column",
      user: { id: "u1", firstName: "Asha" }
    });
  });

  it("withoutContact leaves a row without an account summary alone", () => {
    const row = { id: "s1", email: "x" };
    assert.equal(withoutContact(row), row);
    assert.equal(withoutContact(null), null);
  });

  it("viewConflict passes a successful result through", async () => {
    assert.equal(await viewConflict(Promise.resolve("saved"), () => assert.fail("not called")), "saved");
  });

  it("viewConflict shows a 409's stored record through the reader's view before rethrowing", async () => {
    const conflict = Object.assign(new Error("stale"), {
      details: [
        { field: "version", current: { id: "s1", user: { email: "secret@b.in", firstName: "Asha" } } },
        { field: "other" }
      ]
    });
    await assert.rejects(
      viewConflict(Promise.reject(conflict), async row => withoutContact(row)),
      error => {
        assert.equal(error, conflict);
        assert.deepEqual(error.details[0].current, { id: "s1", user: { firstName: "Asha" } });
        assert.deepEqual(error.details[1], { field: "other" });
        return true;
      }
    );
  });

  it("viewConflict rethrows errors without details unchanged", async () => {
    const boom = new Error("database down");
    await assert.rejects(
      viewConflict(Promise.reject(boom), () => assert.fail("not called")),
      boom
    );
  });
});

describe("toUserSummary", () => {
  it("keeps the summary columns, null for missing ones, and nothing else", () => {
    assert.deepEqual(
      toUserSummary({ id: "u1", firstName: "Asha", lastName: "Rao", passwordHash: "x", role: "PARENT" }),
      {
        id: "u1",
        firstName: "Asha",
        lastName: "Rao",
        email: null,
        phone: null,
        username: null,
        role: "PARENT"
      }
    );
  });
});

describe("sealStudent / openStudent", () => {
  const student = { pen: "29123456789", apaarId: "123456789012", category: "OBC", religion: "Hindu", bloodGroup: "B+" };

  it("encrypts the sensitive fields, leaves others readable, and adds id digests", () => {
    const sealed = sealStudent(student);
    for (const field of ["pen", "apaarId", "category", "religion"]) {
      assert.ok(isEncrypted(sealed[field]), `${field} should be encrypted`);
      assert.ok(!sealed[field].includes(student[field]));
    }
    assert.equal(sealed.bloodGroup, "B+");
    assert.match(sealed.penDigest, /^[0-9a-f]{64}$/);
    assert.match(sealed.apaarIdDigest, /^[0-9a-f]{64}$/);
  });

  it("round-trips, and the digests never leave", () => {
    const opened = openStudent(sealStudent(student));
    assert.deepEqual(opened, student);
    assert.equal("penDigest" in opened, false);
  });

  it("encrypts with a fresh IV each time, while the digest stays the same (uniqueness per school)", () => {
    const a = sealStudent({ pen: "29123456789" });
    const b = sealStudent({ pen: "29123456789" });
    assert.notEqual(a.pen, b.pen);
    assert.equal(a.penDigest, b.penDigest);
  });

  it("passes undefined (not being changed) through and clears with null", () => {
    const sealed = sealStudent({ religion: null, pen: null });
    assert.deepEqual(sealed, { religion: null, pen: null, penDigest: null });
    assert.deepEqual(sealStudent({ bloodGroup: "O+" }), { bloodGroup: "O+" });
    assert.equal(sealStudent(null), null);
  });

  it("does not encrypt twice", () => {
    const once = sealStudent({ category: "SC" });
    assert.equal(sealStudent({ category: once.category }).category, once.category);
  });

  it("reads plain values stored before encryption existed", () => {
    assert.deepEqual(openStudent({ pen: "29123456789", category: "ST" }), { pen: "29123456789", category: "ST" });
    assert.equal(openStudent(undefined), undefined);
  });
});

describe("identifierDigest", () => {
  it("treats spaced and unspaced ids as the same", () => {
    assert.equal(identifierDigest("pen", "29 1234 5678 9"), identifierDigest("pen", "29123456789"));
    assert.equal(identifierDigest("apaarId", " 1234 5678 9012 "), identifierDigest("apaarId", "123456789012"));
  });

  it("keys the digest by field, so the same digits as PEN and as APAAR id differ", () => {
    assert.notEqual(identifierDigest("pen", "123456789012"), identifierDigest("apaarId", "123456789012"));
  });

  it("is null for null and undefined", () => {
    assert.equal(identifierDigest("pen", null), null);
    assert.equal(identifierDigest("pen", undefined), null);
  });
});

describe("sealParent / openParent (annual income)", () => {
  it("moves the income to the encrypted column, rounded to paise", () => {
    const sealed = sealParent({ occupation: "Farmer", annualIncome: 350000.759 });
    assert.equal(sealed.annualIncome, null);
    assert.ok(isEncrypted(sealed.annualIncomeEncrypted));
    assert.equal(openParent(sealed).annualIncome, "350000.76");
    assert.equal(openParent(sealed).occupation, "Farmer");
    assert.equal("annualIncomeEncrypted" in openParent(sealed), false);
  });

  it("writes whole rupees with two decimals, from a number or a numeric string", () => {
    assert.equal(openParent(sealParent({ annualIncome: 120000 })).annualIncome, "120000.00");
    assert.equal(openParent(sealParent({ annualIncome: "99999.5" })).annualIncome, "99999.50");
  });

  it("rounds half-paise by binary floating point (Number#toFixed), not half-up", () => {
    /* Current behaviour: 1000.005 is stored as 1000.00 and 100000.555 as 100000.55, because the
       float is slightly below the half; the money helpers' decimal rounding is not used here */
    assert.equal(openParent(sealParent({ annualIncome: 1000.005 })).annualIncome, "1000.00");
    assert.equal(openParent(sealParent({ annualIncome: "100000.555" })).annualIncome, "100000.55");
  });

  it("clears with null and leaves a body without income alone", () => {
    assert.deepEqual(sealParent({ annualIncome: null }), { annualIncome: null, annualIncomeEncrypted: null });
    const untouched = { occupation: "Teacher" };
    assert.equal(sealParent(untouched), untouched);
  });

  it("reads the old numeric column for rows the backfill has not reached", () => {
    assert.equal(openParent({ annualIncome: "250000.00", annualIncomeEncrypted: null }).annualIncome, "250000.00");
    assert.equal(openParent({ annualIncomeEncrypted: null }).annualIncome, null);
    assert.deepEqual(openParent({ occupation: "Driver" }), { occupation: "Driver" });
  });
});

describe("containsPattern (?search=)", () => {
  it("wraps the text for a contains match", () => {
    assert.equal(containsPattern("Sharma"), "%Sharma%");
  });

  it("escapes LIKE wildcards and the escape character so they match literally", () => {
    assert.equal(containsPattern("100%"), "%100\\%%");
    assert.equal(containsPattern("ADM26_0001"), "%ADM26\\_0001%");
    assert.equal(containsPattern("a\\b"), "%a\\\\b%");
  });

  it("keeps Indian scripts and spaces as they are", () => {
    assert.equal(containsPattern("राम कुमार"), "%राम कुमार%");
  });
});
