import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, post } from "../helpers/harness.js";

/* Privacy (AUD-016, AUD-034, AUD-065, AUD-066, AUD-067, AUD-122): what the audit trail keeps,
   retention and purge, erasure of a person, notices and consents, encryption of identifiers,
   typed documents, import files and the data-subject tools. Uses the year and sections of 03. */

const U = "/api/v1/users";
const t = {};
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

/* A family with values distinctive enough to search every store for */
const distinctive = key => ({
  student: {
    firstName: `Zephyrine${key}`,
    lastName: `Quillfeather${key}`,
    email: `zq${key}@test.school`,
    phone: `+91 90000 1${key.padStart(4, "0")}`,
    dob: "2016-04-12",
    address: `${key} Lotus Lane Bengaluru 560001`
  },
  mother: {
    firstName: `Marigold${key}`,
    lastName: `Quillfeather${key}`,
    email: `mq${key}@test.school`,
    phone: `+91 90000 2${key.padStart(4, "0")}`
  },
  pen: `7${key.padStart(10, "0")}`,
  apaarId: `8${key.padStart(11, "0")}`
});

const admit = (values, extra = {}) =>
  post(`${U}/students`, {
    user: values.student,
    profile: {
      bloodGroup: "AB-",
      category: "OBC",
      religion: "Zoroastrian",
      motherTongue: "Konkani",
      pen: values.pen,
      apaarId: values.apaarId,
      description: `Allergic to peanuts ${values.student.firstName}`
    },
    parents: [
      {
        user: values.mother,
        profile: { occupation: "Astronomer", annualIncome: 987654 },
        relation: "MOTHER",
        isPrimaryContact: true
      }
    ],
    enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id },
    ...extra
  });

describe("Privacy: the audit trail keeps field names, not personal values (AUD-016c)", () => {
  it("stores no personal value of an admission, lists its fields, and sets a retention date", async () => {
    const values = distinctive("101");
    t.auditFamily = values;
    const admitted = (await admit(values)).data;
    await settle();

    const entry = await h.modules.AuditLog.findOne({
      permission: "users.students.admit",
      entityId: admitted.id
    }).lean();
    assert.ok(entry, "the admission is audited");
    assert.equal(entry.payloadPolicy, "fields-v1");
    const text = JSON.stringify(entry);
    for (const value of [
      values.student.firstName,
      values.student.email,
      values.student.phone,
      values.student.address,
      values.mother.firstName,
      values.mother.phone,
      values.pen,
      values.apaarId,
      "Zoroastrian",
      "OBC",
      "Konkani",
      "987654",
      "Astronomer",
      "Allergic"
    ])
      assert.ok(!text.includes(value), `the audit entry holds ${value}`);
    /* What changed is still there: every field name, ids and codes as values */
    assert.equal(entry.payload.user.firstName, "[redacted]");
    assert.equal(entry.payload.profile.religion, "[redacted]");
    assert.equal(entry.payload.parents[0].relation, "MOTHER");
    assert.equal(entry.payload.enrollment.sectionId, world.s1A.id);
    /* Kept two years by default */
    const days = (new Date(entry.retainUntil) - new Date(entry.createdAt)) / 86_400_000;
    assert.ok(Math.abs(days - 730) < 1, `retained ${days} days`);
    const indexes = await h.modules.AuditLog.collection.indexes();
    assert.ok(
      indexes.some(i => i.key.retainUntil === 1 && i.expireAfterSeconds === 0),
      "a TTL index on retainUntil"
    );
  });

  it("minimises entries written before the change (one-off script), once", async () => {
    const { minimiseLegacyAuditEntries } = await import("../../src/common/audit/minimiseLegacy.js");
    const old = await h.modules.AuditLog.collection.insertOne({
      tenantId: h.tenant.id,
      userId: h.admin.id,
      permission: "users.students.update",
      method: "PATCH",
      path: "/api/v1/users/students/x",
      payload: { religion: "Zoroastrian", status: "ACTIVE", reason: "Asked by Mrs Quillfeather" },
      createdAt: new Date("2025-01-10T10:00:00Z")
    });
    const result = await h.inSchool(() => minimiseLegacyAuditEntries(h.tenant.id));
    assert.ok(result.minimised >= 1);
    const after = await h.modules.AuditLog.findById(old.insertedId).lean();
    assert.deepEqual(after.payload, { religion: "[redacted]", status: "ACTIVE", reason: "[redacted]" });
    assert.equal(after.payloadPolicy, "fields-v1");
    assert.equal(new Date(after.retainUntil).toISOString(), "2027-01-10T10:00:00.000Z");
    assert.equal((await h.inSchool(() => minimiseLegacyAuditEntries(h.tenant.id))).minimised, 0, "idempotent");
  });
});
