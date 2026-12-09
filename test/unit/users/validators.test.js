/* The users module's request validators: school-issued usernames, the person schemas
   (staff need an email; students may have none; parents need an email or a mobile), account
   updates that clear contact details, employment details, and the student profile's Indian
   government ids (11-digit UDISE+ PEN, 12-digit APAAR id), admissions (parents, consents)
   and a parent's annual income.

     node --test test/unit/users/validators.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parentProfileSchema } from "../../../src/modules/users/parents/validators/parent.validator.js";
import {
  accountUpdateSchema,
  employmentSchema,
  parentPersonSchema,
  personSchema,
  studentPersonSchema,
  username
} from "../../../src/modules/users/shared/validators/person.validator.js";
import { studentValidators } from "../../../src/modules/users/students/validators/student.validator.js";
import { teacherValidators } from "../../../src/modules/users/teachers/validators/teacher.validator.js";

const ok = (schema, value) => {
  const result = schema.safeParse(value);
  assert.ok(result.success, `expected to pass: ${JSON.stringify(result.error?.issues)}`);
  return result.data;
};
const errors = (schema, value) => {
  const result = schema.safeParse(value);
  assert.ok(!result.success, `expected ${JSON.stringify(value)} to fail`);
  return result.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`);
};

const UUID = "7d0e5f3c-3b1a-4c2e-9f4d-2a6b8c1d0e9f";
const USERNAME_RULE =
  ": must be 3-40 lower-case letters, digits, dot, dash or underscore, starting with a letter or digit";
const REACH_PARENT = "phone: or email is required: the school needs a way to reach the parent";

describe("username", () => {
  it("trims and lower-cases", () => {
    assert.equal(ok(username(), "  Aarav.Sharma_26 "), "aarav.sharma_26");
  });

  it("allows 3 to 40 characters", () => {
    ok(username(), "abc");
    ok(username(), "a".repeat(40));
    assert.deepEqual(errors(username(), "ab"), [USERNAME_RULE]);
    assert.deepEqual(errors(username(), "a".repeat(41)), [USERNAME_RULE]);
  });

  it("refuses a leading dot, an @ (an email is not a username) and non-Latin letters", () => {
    for (const bad of [".aarav", "a@b.in", "आरव", "aarav sharma"])
      assert.deepEqual(errors(username(), bad), [USERNAME_RULE]);
  });
});

describe("personSchema (staff and teachers)", () => {
  const base = { firstName: " Aarav ", lastName: "Sharma", email: "Aarav.Sharma@School.EDU.IN" };

  it("trims names and normalises the email", () => {
    assert.deepEqual(ok(personSchema, base), {
      firstName: "Aarav",
      lastName: "Sharma",
      email: "aarav.sharma@school.edu.in"
    });
  });

  it("requires an email, and a blank one is not 'missing' but invalid", () => {
    assert.deepEqual(errors(personSchema, { firstName: "A", lastName: "B" }), ["email: is required"]);
    assert.deepEqual(errors(personSchema, { ...base, email: "" }), ["email: must be a valid email"]);
  });

  it("takes gender in upper case only", () => {
    assert.deepEqual(errors(personSchema, { ...base, gender: "male" }), [
      "gender: must be one of: MALE, FEMALE, OTHER"
    ]);
    assert.equal(ok(personSchema, { ...base, gender: "OTHER" }).gender, "OTHER");
  });

  it("refuses a DD-MM-YYYY date of birth (both the format and the range rule report it)", () => {
    assert.deepEqual(errors(personSchema, { ...base, dob: "15-04-2015" }), [
      "dob: must be a valid date (YYYY-MM-DD)",
      "dob: must be on or after 1900-01-01"
    ]);
    assert.equal(ok(personSchema, { ...base, dob: "2015-04-15" }).dob, "2015-04-15");
  });
});

describe("studentPersonSchema / parentPersonSchema (families)", () => {
  it("a student needs no email or phone; blank form fields count as not given", () => {
    const student = ok(studentPersonSchema, { firstName: "A", lastName: "B", email: "", phone: "  " });
    assert.equal(student.email, undefined);
    assert.equal(student.phone, undefined);
    assert.equal(student.firstName, "A");
  });

  it("a student's email of null is refused (only blank strings mean 'not given')", () => {
    assert.deepEqual(errors(studentPersonSchema, { firstName: "A", lastName: "B", email: null }), [
      "email: is required"
    ]);
  });

  it("a parent needs an email or a mobile number, and blanks do not count", () => {
    assert.deepEqual(errors(parentPersonSchema, { firstName: "A", lastName: "B" }), [REACH_PARENT]);
    assert.deepEqual(errors(parentPersonSchema, { firstName: "A", lastName: "B", email: " ", phone: "" }), [
      REACH_PARENT
    ]);
    assert.equal(ok(parentPersonSchema, { firstName: "A", lastName: "B", phone: "98765 43210" }).phone, "98765 43210");
    assert.equal(ok(parentPersonSchema, { firstName: "A", lastName: "B", email: "P@X.in" }).email, "p@x.in");
  });
});

describe("accountUpdateSchema / employmentSchema", () => {
  const base = { firstName: "Aarav", lastName: "Sharma" };

  it("clears email, phone and username with null", () => {
    assert.deepEqual(ok(accountUpdateSchema, { ...base, email: null, phone: null, username: null }), {
      ...base,
      email: null,
      phone: null,
      username: null
    });
  });

  it("expects all three to be sent (null to clear), not left out", () => {
    assert.deepEqual(errors(accountUpdateSchema, { ...base, email: "a@b.in" }), [
      "phone: is required",
      "username: is required"
    ]);
  });

  it("checks employment type and keeps blood groups short", () => {
    ok(employmentSchema, { joiningDate: "2024-06-01", employmentType: "PART_TIME", bloodGroup: "O+" });
    assert.deepEqual(errors(employmentSchema, { employmentType: "CONTRACT", bloodGroup: "AB+ positive" }), [
      "employmentType: must be one of: FULL_TIME, PART_TIME",
      "bloodGroup: must be at most 10 characters"
    ]);
  });
});

describe("student profile: PEN and APAAR id", () => {
  const update = studentValidators.update.body;

  it("accepts the 11-digit UDISE+ PEN", () => {
    assert.deepEqual(ok(update, { pen: "29123456789" }), { pen: "29123456789" });
  });

  it("refuses a PEN with inner spaces or the wrong length", () => {
    /* The stored digest ignores spaces (sensitiveFields.util), but the form must send digits only */
    for (const pen of ["29 1234 5678 9", "2912345678", "291234567890"])
      assert.deepEqual(errors(update, { pen }), ["pen: must be the 11-digit PEN from UDISE+"]);
  });

  it("accepts the 12-digit APAAR id, trimmed", () => {
    assert.deepEqual(ok(update, { apaarId: " 123456789012 " }), { apaarId: "123456789012" });
  });

  it("refuses an 11-digit or lettered APAAR id", () => {
    for (const apaarId of ["12345678901", "12345678901A"])
      assert.deepEqual(errors(update, { apaarId }), ["apaarId: must be the 12-digit APAAR id"]);
  });

  it("clears an id entered by mistake with an emptied field or null", () => {
    assert.deepEqual(ok(update, { pen: "  " }), { pen: null });
    assert.deepEqual(ok(update, { apaarId: null }), { apaarId: null });
    assert.deepEqual(ok(update, { apaarConsentOn: "" }), { apaarConsentOn: null });
  });

  it("ignores an admission number sent by a client: it never changes", () => {
    assert.deepEqual(errors(update, { admissionNumber: "ADM26-0001" }), [
      ": must include at least one field to update"
    ]);
  });

  it("takes the student's own sign-in mode from its list", () => {
    assert.deepEqual(errors(update, { studentLogin: "SOMETIMES" }), [
      "studentLogin: must be one of: CLASS, ALLOWED, NONE"
    ]);
  });
});

describe("student profile: social category and religion are codes (AUD-143)", () => {
  const update = studentValidators.update.body;

  it("takes a code or its label in any case and stores the code", () => {
    assert.deepEqual(ok(update, { category: "obc", religion: "Hindu" }), { category: "OBC", religion: "HINDU" });
    assert.deepEqual(ok(update, { category: " General ", religion: "PARSI" }), {
      category: "GENERAL",
      religion: "PARSI"
    });
  });

  it("refuses free text not on the lists", () => {
    assert.deepEqual(errors(update, { category: "BC-A" }), ["category: must be one of: GENERAL, SC, ST, OBC"]);
    assert.deepEqual(errors(update, { religion: "Zoroastrian" }), [
      "religion: must be one of: HINDU, MUSLIM, CHRISTIAN, SIKH, BUDDHIST, PARSI, JAIN, OTHER"
    ]);
  });

  it("clears with an emptied field or null", () => {
    assert.deepEqual(ok(update, { category: "", religion: null }), { category: null, religion: null });
  });
});

describe("admission body", () => {
  const admit = studentValidators.admit.body;
  const minimal = {
    user: { firstName: "Aarav", lastName: "Sharma" },
    enrollment: { academicYearId: UUID, sectionId: UUID }
  };

  it("fills defaults: empty profile, no parents (with a reason), a NEW admission", () => {
    const body = ok(admit, { ...minimal, noGuardianReason: "In the care of a children's home" });
    assert.deepEqual(body.profile, {});
    assert.deepEqual(body.parents, []);
    assert.equal(body.enrollment.admissionType, "NEW");
  });

  it("needs a parent or guardian, or a reason why there is none, never both (AUD-136)", () => {
    assert.deepEqual(errors(admit, minimal), [
      "parents: must name at least one parent or guardian, or send noGuardianReason saying why there is none"
    ]);
    const parents = [{ parentId: UUID, relation: "GUARDIAN" }];
    assert.deepEqual(errors(admit, { ...minimal, parents, noGuardianReason: "x" }), [
      "noGuardianReason: is only for a student admitted with no parent or guardian"
    ]);
  });

  it("allows at most four parents", () => {
    const parents = Array.from({ length: 5 }, () => ({ parentId: UUID, relation: "FATHER" }));
    assert.deepEqual(errors(admit, { ...minimal, parents }), ["parents: must contain at most 4 items"]);
  });

  it("a new parent in the admission still needs an email or a phone", () => {
    const parents = [{ user: { firstName: "Sunita", lastName: "Sharma" }, relation: "MOTHER" }];
    assert.deepEqual(errors(admit, { ...minimal, parents }), [`parents.0.user.${REACH_PARENT}`]);
  });

  it("an existing parent by id defaults to not being the primary contact", () => {
    const body = ok(admit, { ...minimal, parents: [{ parentId: UUID, relation: "GUARDIAN" }] });
    assert.deepEqual(body.parents, [{ parentId: UUID, relation: "GUARDIAN", isPrimaryContact: false }]);
  });

  it("takes one consent decision per purpose", () => {
    const consents = [
      { purpose: "GOV_APAAR", status: "GIVEN" },
      { purpose: "GOV_APAAR", status: "REFUSED" }
    ];
    const parents = [{ parentId: UUID, relation: "MOTHER" }];
    assert.deepEqual(errors(admit, { ...minimal, parents, consents }), ["consents: one decision per purpose"]);
    ok(admit, { ...minimal, parents, consents: [{ purpose: "GOV_APAAR", status: "GIVEN", givenByParentIndex: 0 }] });
  });
});

describe("parent profile: annual income", () => {
  it("coerces a numeric string and keeps its decimals (rounded to paise when sealed)", () => {
    assert.equal(ok(parentProfileSchema, { annualIncome: "350000.759" }).annualIncome, 350000.759);
  });

  it("refuses Indian digit grouping (3,50,000), negatives and more than 999 crore", () => {
    assert.deepEqual(errors(parentProfileSchema, { annualIncome: "3,50,000" }), ["annualIncome: must be a number"]);
    assert.deepEqual(errors(parentProfileSchema, { annualIncome: -1 }), ["annualIncome: must be at least 0"]);
    assert.deepEqual(errors(parentProfileSchema, { annualIncome: 1e10 }), ["annualIncome: must be at most 9999999999"]);
  });

  it("reads an emptied income field as 'not given' (null), not as 0", () => {
    assert.equal(ok(parentProfileSchema, { annualIncome: "" }).annualIncome, null);
    assert.equal(ok(parentProfileSchema, { annualIncome: "  " }).annualIncome, null);
    assert.equal(ok(parentProfileSchema, { annualIncome: null }).annualIncome, null);
    assert.equal(ok(parentProfileSchema, { annualIncome: "0" }).annualIncome, 0);
    assert.equal("annualIncome" in ok(parentProfileSchema, {}), false);
  });
});

describe("teacher profile: years of experience", () => {
  const profile = teacherValidators.update.body;
  it("reads an emptied field as 'not given' (null), not as 0", () => {
    assert.equal(ok(profile, { experienceYears: "" }).experienceYears, null);
    assert.equal(ok(profile, { experienceYears: "12" }).experienceYears, 12);
    assert.deepEqual(errors(profile, { experienceYears: "61" }), ["experienceYears: must be at most 60"]);
  });
});
