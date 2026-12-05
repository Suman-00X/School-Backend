import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { request, uuid } from "../helpers/harness.js";
import { seededSchool } from "../helpers/seeded-school.js";
import { EXPECTED_ACCESS, ROLES } from "../fixtures/expected-access.js";

/* AUD-025: every row of the hand-written expectation table (test/fixtures/expected-access.js)
   over HTTP, for every built-in role, with real tokens in the seeded school. The expected
   answer comes from the table, never from the route's own permission. */

const PDF = Buffer.from("%PDF-1.4\n%expected access\n");
const show = res => `${res.status} ${JSON.stringify(res.body ?? res.buffer.toString().slice(0, 200)).slice(0, 300)}`;
const isRefusal = res => res.status === 403 && res.body?.error?.code === "FORBIDDEN";

const ctx = { tokens: {}, ids: {} };

const fill = path =>
  path.replace(/\{(\w+)\}/g, (_, name) => {
    if (name === "missing") return uuid();
    assert.ok(ctx.ids[name], `no seeded record for {${name}}`);
    return ctx.ids[name];
  });

const upload = async (token, fields) => {
  const form = new FormData();
  form.append("file", new Blob([PDF], { type: "application/pdf" }), "document.pdf");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const res = await request("POST", "/api/v1/files", { as: token, form });
  assert.equal(res.status, 201, show(res));
  return res.body.data;
};

describe("expected access: the hand-written table, every built-in role (AUD-025)", () => {
  before(async () => {
    const school = await seededSchool();
    const api = (path, as) => school.api("GET", path, as);
    for (const [role, account] of Object.entries(school.plain)) ctx.tokens[role] = account.token;

    /* A teacher with sections: the class teacher of the first section, and a student of it */
    const section = (await api("/academics/sections?limit=1")).data[0];
    const teacher = school.accounts.find(a => a.role === "TEACHER" && a.profileId === section.classTeacherId);
    assert.ok(teacher, "the seeded section has a class teacher with an account");
    ctx.tokens.TEACHER = teacher.token;
    const student = (await api("/users/students?limit=1", teacher.token)).data[0];
    assert.ok(student, "the class teacher sees a student");

    /* A family of the seeded school */
    ctx.tokens.PARENT = school.accounts.find(a => a.role === "PARENT").token;
    ctx.tokens.STUDENT = school.accounts.find(a => a.role === "STUDENT").token;

    const exam = (await api(`/academics/exams?limit=1`)).data[0];
    const staff = (await api("/users/staff?limit=1")).data[0];
    const staffFile = await upload(school.adminToken, {
      ownerType: "STAFF",
      ownerId: staff.id,
      category: "DOCUMENT",
      documentType: "QUALIFICATION"
    });
    const studentFile = await upload(school.adminToken, {
      ownerType: "STUDENT",
      ownerId: student.id,
      category: "DOCUMENT",
      documentType: "BIRTH_CERTIFICATE"
    });
    ctx.ids = {
      sectionId: section.id,
      studentId: student.id,
      examId: exam.id,
      invoiceId: (await api("/finance/invoices?limit=1")).data[0].id,
      paymentId: (await api("/finance/payments?limit=1")).data[0].id,
      parentId: (await api("/users/parents?limit=1")).data[0].id,
      staffId: staff.id,
      routeId: (await api("/transport/routes?limit=1")).data[0].id,
      staffFileId: staffFile.id,
      studentFileId: studentFile.id
    };
  });

  it("names every built-in role, and only those", () => {
    assert.equal(ROLES.length, 13);
    for (const row of EXPECTED_ACCESS)
      for (const role of [...row.allowed, ...(row.readers ?? []), ...(row.notFound ?? [])])
        assert.ok(ROLES.includes(role), `${row.group}: unknown role ${role}`);
  });

  for (const row of EXPECTED_ACCESS) {
    describe(row.group, () => {
      for (const role of ROLES) {
        const allowed = row.allowed.includes(role);
        const notFound = Boolean(row.notFound?.includes(role));
        const reader = row.fields ? (row.readers ?? row.allowed).includes(role) : allowed || notFound;
        const outcome = row.fields
          ? !reader
            ? "refused"
            : allowed
              ? `reads it with ${row.fields.join(", ")}`
              : `reads it without ${row.fields.join(", ")}`
          : notFound
            ? "not found (owner-type rule)"
            : allowed
              ? "allowed"
              : "refused";

        it(`${role}: ${outcome}`, async () => {
          for (const [method, template] of row.requests) {
            const url = `/api/v1${fill(template)}`;
            const res = await request(method, url, { as: ctx.tokens[role], body: method === "GET" ? undefined : {} });
            const where = `${role} ${method} ${template}: ${show(res)}`;
            if (!reader) {
              assert.ok(isRefusal(res), `expected 403: ${where}`);
            } else if (notFound) {
              assert.equal(res.status, 404, `expected 404: ${where}`);
            } else if (method === "GET") {
              assert.equal(res.status, 200, `expected 200: ${where}`);
              if (row.fields) {
                const record = res.body.data;
                for (const field of row.fields)
                  assert.equal(field in record, allowed, `${field} ${allowed ? "missing" : "present"}: ${where}`);
              }
            } else {
              /* Past the permission check; the request carries nothing valid, so nothing runs */
              assert.ok(!isRefusal(res), `refused but the table allows it: ${where}`);
              assert.ok(res.status >= 400 && res.status < 500, `expected a 4xx (nothing may run): ${where}`);
            }
          }
        });
      }
    });
  }
});
