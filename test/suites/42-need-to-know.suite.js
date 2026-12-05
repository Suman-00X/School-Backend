import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { h, world, request, get } from "../helpers/harness.js";

/* AUD-017 (AR-C2A-1, AR-C2A-2): back-office roles see the student and parent directory they
   need, not children's sensitive details, parents' income or other people's documents */

const U = "/api/v1/users";
const STUDENT_SENSITIVE = [
  "bloodGroup",
  "category",
  "religion",
  "pen",
  "apaarId",
  "apaarConsentOn",
  "motherTongue",
  "description"
];
const PARENT_SENSITIVE = ["occupation", "annualIncome", "description"];
const PDF = Buffer.from("%PDF-1.4\n%need to know\n");

const as = token => ({ as: token });
const keysAbsent = (row, keys, what) => {
  for (const key of keys) assert.ok(!(key in row), `${what}: ${key} must be left out`);
};

/* The audit trail is written just after the response */
const auditEntry = async filter => {
  for (let i = 0; i < 100; i++) {
    const entry = await h.modules.AuditLog.findOne({ tenantId: h.tenant.id, ...filter })
      .sort({ createdAt: -1 })
      .lean();
    if (entry) return entry;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return assert.fail(`no audit entry for ${JSON.stringify(filter)}`);
};

const upload = (fields, token = h.tokens.admin) => {
  const form = new FormData();
  form.append("file", new Blob([PDF], { type: "application/pdf" }), "id-proof.pdf");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return request("POST", "/api/v1/files", { as: token, form });
};

const t = {};

describe("need-to-know: students", () => {
  before(async () => {
    await request("PATCH", `${U}/students/${world.s1.id}`, {
      body: { category: "OBC", religion: "Hindu", bloodGroup: "B+", motherTongue: "Hindi" }
    });
  });

  it("module managers read the directory only: no sensitive fields, no contact details", async () => {
    for (const token of [h.tokens.librarian, h.tokens.inventoryManager, h.tokens.helpdeskManager, h.tokens.hrManager]) {
      const list = await get(`${U}/students?limit=100`, as(token));
      assert.ok(list.data.length > 0);
      for (const row of list.data) {
        keysAbsent(row, STUDENT_SENSITIVE, "directory row");
        keysAbsent(row.user, ["email", "phone"], "directory row user");
        assert.ok(row.user.firstName && row.admissionNumber);
      }
      const one = (await get(`${U}/students/${world.s1.id}`, as(token))).data;
      keysAbsent(one, STUDENT_SENSITIVE, "directory record");
      keysAbsent(one.user, ["email", "phone"], "directory record user");
    }
  });

  it("transport and the accountant also see contact details, never the sensitive fields", async () => {
    for (const token of [h.tokens.transportManager, h.tokens.hostelManager, h.tokens.accountant]) {
      const one = (await get(`${U}/students/${world.s1.id}`, as(token))).data;
      keysAbsent(one, STUDENT_SENSITIVE, "contact reader");
      assert.ok(one.user.email, "contact readers see the email");
    }
  });

  it("the office reads the sensitive fields one record at a time; lists never carry them", async () => {
    const list = await get(`${U}/students?limit=100`, as(h.tokens.office));
    for (const row of list.data) keysAbsent(row, STUDENT_SENSITIVE, "office list row");
    assert.ok(
      list.data.some(row => row.user.email),
      "the office list keeps contact details"
    );

    const one = (await get(`${U}/students/${world.s1.id}`, as(h.tokens.office))).data;
    assert.equal(one.category, "OBC");
    assert.equal(one.religion, "Hindu");
    /* Who read whose sensitive details is recorded, never the values */
    const entry = await auditEntry({ access: "SENSITIVE_READ", entityId: world.s1.id, userId: world.office.userId });
    assert.equal(entry.method, "GET");
    assert.doesNotMatch(JSON.stringify(entry), /Hindu|OBC/);
  });

  it("teachers see their own sections' students with contact details, without the sensitive fields", async () => {
    const list = await get(`${U}/students?limit=100`, as(h.tokens.teacher));
    assert.ok(list.data.length > 0, "the teacher has students");
    for (const row of list.data) keysAbsent(row, STUDENT_SENSITIVE, "teacher list row");
    const one = (await get(`${U}/students/${list.data[0].id}`, as(h.tokens.teacher))).data;
    keysAbsent(one, STUDENT_SENSITIVE, "teacher record");
    assert.ok(one.user.email);
  });

  it("search by email or phone only for those who may read them", async () => {
    const email = (await get(`${U}/students/${world.s1.id}`, as(h.tokens.office))).data.user.email;
    const byOffice = await get(`${U}/students?search=${encodeURIComponent(email)}`, as(h.tokens.office));
    assert.equal(byOffice.meta.total, 1);
    const byLibrarian = await get(`${U}/students?search=${encodeURIComponent(email)}`, as(h.tokens.librarian));
    assert.equal(byLibrarian.meta.total, 0, "an email search would tell whose address it is");
  });

  it("attendance histories are for the office, management and teachers", async () => {
    for (const token of [h.tokens.inventoryManager, h.tokens.librarian, h.tokens.accountant]) {
      const res = await request("GET", `/api/v1/academics/attendance/students/${world.s1.id}`, as(token));
      assert.equal(res.status, 403);
    }
  });
});

describe("need-to-know: parents", () => {
  it("guardians' contact details for those who deal with the family; 403 for the others", async () => {
    for (const token of [h.tokens.librarian, h.tokens.inventoryManager, h.tokens.helpdeskManager, h.tokens.hrManager]) {
      assert.equal((await request("GET", `${U}/students/${world.s1.id}/parents`, as(token))).status, 403);
      assert.equal((await request("GET", `${U}/parents`, as(token))).status, 403);
      assert.equal((await request("GET", `${U}/parents/${world.motherId}`, as(token))).status, 403);
    }
    const links = await get(`${U}/students/${world.s1.id}/parents`, as(h.tokens.transportManager));
    assert.ok(links.data.length > 0);
    for (const link of links.data) {
      assert.ok(link.parent.user.firstName);
      keysAbsent(link.parent, PARENT_SENSITIVE, "a student's parents");
    }
  });

  it("income and occupation only for the office and management, on the parent's own record", async () => {
    await request("PATCH", `${U}/parents/${world.motherId}`, {
      body: { occupation: "Engineer", annualIncome: 900000 }
    });

    const accountant = (await get(`${U}/parents/${world.motherId}`, as(h.tokens.accountant))).data;
    keysAbsent(accountant, PARENT_SENSITIVE, "accountant");
    assert.ok(accountant.user.email, "the accountant keeps the contact details");
    for (const row of (await get(`${U}/parents?limit=100`, as(h.tokens.office))).data) {
      keysAbsent(row, PARENT_SENSITIVE, "parent list row");
    }

    const office = (await get(`${U}/parents/${world.motherId}`, as(h.tokens.office))).data;
    assert.equal(office.occupation, "Engineer");
    assert.equal(Number(office.annualIncome), 900000);
    await auditEntry({ access: "SENSITIVE_READ", entityId: world.motherId, userId: world.office.userId });
  });
});

describe("need-to-know: documents", () => {
  before(async () => {
    /* A type that is not restricted (AUD-067), so only the owner type decides who reads them */
    const student = await upload({
      ownerType: "STUDENT",
      ownerId: world.s1.id,
      category: "DOCUMENT",
      documentType: "QUALIFICATION"
    });
    const staff = await upload({
      ownerType: "STAFF",
      ownerId: world.office.id,
      category: "DOCUMENT",
      documentType: "QUALIFICATION"
    });
    const general = await upload({ ownerType: "GENERAL", category: "DOCUMENT" });
    assert.equal(student.status, 201, JSON.stringify(student.body));
    assert.equal(staff.status, 201, JSON.stringify(staff.body));
    t.studentFile = student.body.data;
    t.staffFile = staff.body.data;
    t.generalFile = general.body.data;
  });

  const link = (file, token) => request("GET", `/api/v1/files/${file.id}/download-url`, as(token));

  it("module managers reach general documents only", async () => {
    for (const token of [h.tokens.inventoryManager, h.tokens.librarian, h.tokens.accountant]) {
      assert.equal((await get("/api/v1/files?ownerType=STUDENT", as(token))).meta.total, 0);
      assert.equal((await get("/api/v1/files?ownerType=STAFF", as(token))).meta.total, 0);
      const all = await get("/api/v1/files?limit=100", as(token));
      assert.ok(all.data.every(f => f.ownerType === "GENERAL"));
      assert.equal((await link(t.studentFile, token)).status, 404);
      assert.equal((await link(t.staffFile, token)).status, 404);
      assert.equal((await request("GET", `/api/v1/files/${t.studentFile.id}`, as(token))).status, 404);
      assert.equal((await link(t.generalFile, token)).status, 200);
    }
  });

  it("HR reads staff documents, the office student documents, each with the owner's name", async () => {
    assert.equal((await link(t.staffFile, h.tokens.hrManager)).status, 200);
    assert.equal((await link(t.studentFile, h.tokens.hrManager)).status, 404);
    const hrList = await get("/api/v1/files?ownerType=STAFF", as(h.tokens.hrManager));
    assert.equal(hrList.data.find(f => f.id === t.staffFile.id).ownerName, "Foffice Loffice");

    assert.equal((await link(t.studentFile, h.tokens.office)).status, 200);
    assert.equal((await link(t.staffFile, h.tokens.office)).status, 404);
    const officeList = await get(`/api/v1/files?ownerType=STUDENT&ownerId=${world.s1.id}`, as(h.tokens.office));
    assert.match(officeList.data[0].ownerName, /· ADM/);
  });

  it("download links live five minutes and record who asked for which file", async () => {
    const res = await link(t.studentFile, h.tokens.office);
    const minutesLeft = (new Date(res.body.data.expiresAt) - Date.now()) / 60_000;
    assert.ok(minutesLeft > 4 && minutesLeft <= 5, `link lives ${minutesLeft} minutes`);
    assert.match(res.body.message, /valid for 5 minutes/);
    const entry = await auditEntry({ access: "DOWNLOAD_LINK", entityId: t.studentFile.id });
    assert.equal(entry.userId, world.office.userId);
    assert.equal(entry.payload.ownerType, "STUDENT");
    assert.equal(entry.payload.ownerId, world.s1.id);
    assert.doesNotMatch(JSON.stringify(entry), /files\/signed|X-Amz/, "the link itself is not kept");
  });
});
