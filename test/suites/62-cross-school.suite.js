import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { h, request, tokenFor } from "../helpers/harness.js";
import { SEED_CODE, seededSchool } from "../helpers/seeded-school.js";

/* AUD-025 (TEST-005, TEN-006): school A (the test school, TST) attacks school B (the seeded
   school, full of real records) with A's own tokens and B's ids: every read by id, every list,
   a set of writes with valid bodies, files, the portal, and tampered headers, hosts, school
   codes and tokens. Everything is refused or empty, and B's records are read back unchanged. */

const { routes } = JSON.parse(
  execFileSync(process.execPath, [path.join(import.meta.dirname, "../helpers/route-manifest.js")], {
    maxBuffer: 64 * 1024 * 1024
  })
);

const s = { ids: new Map(), all: new Set() };
const show = res => `${res.status} ${JSON.stringify(res.body ?? res.buffer.toString().slice(0, 200)).slice(0, 300)}`;
const asA = () => h.tokens.admin;
const parentOf = route => route.path.replace(/\/:\w+$/, "");

/* B's ids that appear in an answer */
const leaked = res => {
  const text = res.buffer.toString("utf8");
  return [...s.all].filter(id => text.includes(id));
};

/* B's records as B sees them: compared before and after the attacks */
const stateOfB = async () => {
  const { api } = s.school;
  const student = (await api("GET", `/users/students/${s.b.studentId}`)).data;
  const invoice = (await api("GET", `/finance/invoices/${s.b.invoiceId}`)).data;
  const payment = (await api("GET", `/finance/payments/${s.b.paymentId}`)).data;
  const ticket = (await api("GET", `/helpdesk/tickets/${s.b.ticketId}`)).data;
  const account = (await api("GET", `/users/${s.b.userId}`)).data;
  const file = await request("GET", `/api/v1/files/${s.b.fileId}`, { as: s.school.adminToken });
  return {
    student: [student.user.firstName, student.user.lastName, student.isActive],
    invoice: [invoice.status, invoice.amountPaid, invoice.balance, invoice.payments?.length],
    payment: [payment.status, payment.refundedAmount],
    ticket: [ticket.status, ticket.messages?.length ?? null],
    account: [account.role, account.status],
    file: file.status,
    students: (await api("GET", "/users/students?limit=1")).meta.total,
    refunds: (await api("GET", "/finance/refunds?limit=1")).meta.total,
    marks: (await api("GET", `/academics/marks?sectionId=${s.b.sectionId}&examId=${s.b.examId}`)).data.length
  };
};

describe("cross-school: school A's tokens never reach school B's records (AUD-025)", () => {
  before(async () => {
    const school = await seededSchool();
    s.school = school;
    const { api } = school;

    /* Every list B's administrator can read, and its ids */
    const lists = routes.filter(
      r =>
        r.method === "GET" &&
        !r.isPublic &&
        !r.path.includes(":") &&
        !r.requiredQuery.length &&
        r.permission?.roles.includes("ADMIN") &&
        !/\/(exports|pdf|template|activity)/.test(r.path)
    );
    for (const route of lists) {
      const res = await request("GET", `${route.path}?limit=5`, { as: school.adminToken });
      const rows = Array.isArray(res.body?.data) ? res.body.data : [];
      const ids = rows.map(row => row?.id).filter(id => typeof id === "string" && id.length >= 24);
      if (ids.length) s.ids.set(route.path, ids);
      for (const id of ids) s.all.add(id);
    }

    /* Records the writes and the state check use */
    const student = (await api("GET", "/users/students?limit=1")).data[0];
    const section = (await api("GET", "/academics/sections?limit=1")).data[0];
    const exam = (await api("GET", "/academics/exams?limit=1")).data[0];
    const payment = (await api("GET", "/finance/payments?limit=20")).data.find(p => p.status === "SUCCEEDED");
    const invoice = (await api("GET", "/finance/invoices?limit=50")).data.find(i => Number(i.balance) > 0);
    const paper = (await api("GET", `/academics/exams/${exam.id}/papers?sectionId=${section.id}`)).data[0];
    const parentAccount = school.accounts.find(a => a.role === "PARENT");
    const child = (await api("GET", "/me/students", parentAccount.token)).data[0];
    const category = (await api("GET", "/me/helpdesk/categories", parentAccount.token)).data[0];
    const ticket = (
      await api("POST", "/me/helpdesk/tickets", parentAccount.token, {
        categoryId: category.id,
        type: "QUERY",
        subject: "Library card",
        description: "How do we renew the library card?",
        studentId: child.id
      })
    ).data;
    const form = new FormData();
    form.append("file", new Blob([Buffer.from("%PDF-1.4\n%school B\n")], { type: "application/pdf" }), "b.pdf");
    for (const [key, value] of Object.entries({ ownerType: "GENERAL", category: "DOCUMENT" })) form.append(key, value);
    const file = (await request("POST", "/api/v1/files", { as: school.adminToken, form })).body.data;
    s.b = {
      studentId: student.id,
      userId: student.userId,
      sectionId: section.id,
      examId: exam.id,
      paperId: paper.id,
      paymentId: payment.id,
      invoiceId: invoice.id,
      ticketId: ticket.id,
      fileId: file.id,
      childId: child.id,
      yearId: section.academicYearId
    };
    for (const id of Object.values(s.b)) s.all.add(id);

    /* A family account in school A (no children): the portal attacker */
    const { db } = await import("../../src/common/database/postgres.js");
    const [parent] = await h.inSchool(() =>
      db
        .insert(h.schema.users)
        .values({
          tenantId: h.tenant.id,
          firstName: "Cross",
          lastName: "School",
          email: "cross.school.parent@test.school",
          role: "PARENT"
        })
        .returning()
    );
    s.parentA = tokenFor(parent.id, "PARENT");
    s.before = await stateOfB();
  });

  it("found B's records in many lists (the attacks below use them)", () => {
    assert.ok(s.ids.size >= 40, `only ${s.ids.size} of B's lists had rows`);
    assert.ok(s.all.size >= 150, `only ${s.all.size} of B's ids`);
  });

  /* ---------- reads by id ---------- */
  const byId = routes.filter(r => r.byId && !r.isPublic && r.permission?.roles.includes("ADMIN"));
  it("every read by id with a B id is refused (404, 403 or 422) to school A's administrator, with nothing of B", async () => {
    const failures = [];
    let tried = 0;
    for (const route of byId) {
      const ids = s.ids.get(parentOf(route));
      if (!ids || (route.path.match(/:/g) ?? []).length !== 1) continue;
      tried++;
      const res = await request("GET", route.path.replace(/:\w+$/, ids[0]), { as: asA() });
      /* 422: this school has no such year/record to read it in; never a 2xx */
      if (![403, 404, 422].includes(res.status) || leaked(res).length) failures.push(`${route.path}: ${show(res)}`);
    }
    assert.ok(tried >= 40, `only ${tried} routes tried`);
    assert.deepEqual(failures, []);
  });

  it("no list, search or summary of school A shows B's records", async () => {
    const failures = [];
    for (const listPath of s.ids.keys()) {
      const res = await request("GET", `${listPath}?limit=100`, { as: asA() });
      if (res.status >= 500 || leaked(res).length) failures.push(`${listPath}: ${res.status} ${leaked(res).join(",")}`);
    }
    const search = await request("GET", "/api/v1/users/students?search=Riya", { as: asA() });
    assert.ok(!JSON.stringify(search.body).includes("Pandey"), show(search));
    assert.deepEqual(failures, []);
  });

  /* ---------- writes ---------- */
  it("writes on B's ids change nothing in school B", async () => {
    const b = s.b;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const attempts = [
      ["PATCH", `/users/students/${b.studentId}`, { user: { firstName: "Hacked" } }],
      ["DELETE", `/users/${b.userId}`],
      ["PUT", `/users/${b.userId}/role`, { role: "ADMIN" }],
      ["POST", `/finance/invoices/${b.invoiceId}/payments`, { amount: 1, method: "CASH", paidOn: today }],
      ["POST", `/finance/invoices/${b.invoiceId}/cancellation`, { reason: "From another school" }],
      ["POST", `/finance/payments/${b.paymentId}/void`, { reason: "From another school" }],
      [
        "POST",
        `/finance/payments/${b.paymentId}/refunds`,
        { amount: 1, method: "CASH", reason: "From another school" }
      ],
      ["DELETE", `/files/${b.fileId}`],
      ["POST", `/helpdesk/tickets/${b.ticketId}/replies`, { body: "From another school" }],
      ["POST", `/academics/marks`, { examPaperId: b.paperId, studentId: b.studentId, marksObtained: 1 }],
      ["POST", `/academics/attendance`, { sectionId: b.sectionId, date: today, records: [] }]
    ];
    const failures = [];
    for (const [method, url, body] of attempts) {
      const res = await request(method, `/api/v1${url}`, { as: asA(), body });
      /* 404 (not in this school), 400/422 (the id is not one of this school's): never done */
      if (res.status < 400 || res.status >= 500 || leaked(res).length) failures.push(`${method} ${url}: ${show(res)}`);
    }
    assert.deepEqual(failures, []);
    assert.deepEqual(await stateOfB(), s.before);
  });

  /* ---------- files ---------- */
  it("school A cannot list, open, sign or delete B's file; B's own link still works", async () => {
    for (const url of [`/api/v1/files/${s.b.fileId}`, `/api/v1/files/${s.b.fileId}/download-url`]) {
      const res = await request("GET", url, { as: asA() });
      assert.equal(res.status, 404, show(res));
    }
    const link = (await s.school.api("GET", `/files/${s.b.fileId}/download-url`)).data;
    /* The link names the public API address (APP_URL); the test server listens elsewhere */
    const signed = new URL(link.url, h.base);
    const download = await fetch(`${h.base}${signed.pathname}${signed.search}`);
    assert.equal(download.status, 200);
    assert.match(Buffer.from(await download.arrayBuffer()).toString(), /school B/);
  });

  /* ---------- the portal ---------- */
  it("a parent of school A gets 404 for B's child on the portal", async () => {
    for (const suffix of ["fees", "attendance", "timetable", "report-cards", "homework"]) {
      const res = await request("GET", `/api/v1/me/students/${s.b.childId}/${suffix}`, { as: s.parentA });
      assert.ok([403, 404, 422].includes(res.status) && !leaked(res).length, `${suffix}: ${show(res)}`);
    }
    assert.deepEqual((await request("GET", "/api/v1/me/students", { as: s.parentA })).body.data, []);
  });

  /* ---------- tampering ---------- */
  it("headers, host, query and year naming school B do not switch school A's requests to B", async () => {
    const headers = {
      "x-tenant-id": s.school.tenant.id,
      "x-tenant": SEED_CODE,
      "x-school-code": SEED_CODE,
      "x-school-id": s.school.tenant.id,
      "x-forwarded-host": "seed.example",
      "x-academic-year-id": s.b.yearId
    };
    const student = await request("GET", `/api/v1/users/students/${s.b.studentId}?tenantId=${s.school.tenant.id}`, {
      as: asA(),
      headers
    });
    assert.ok([400, 404].includes(student.status), show(student));
    const list = await request("GET", `/api/v1/users/students?limit=100&schoolCode=${SEED_CODE}`, {
      as: asA(),
      headers
    });
    assert.deepEqual(leaked(list), [], show(list));
  });

  it("a token naming school B with school A's account, or the reverse, is refused (401)", async () => {
    const forged = jwt.sign(
      { userId: h.admin.id, tenantId: s.school.tenant.id, role: "ADMIN", typ: "access", sid: crypto.randomUUID() },
      "test-secret",
      { expiresIn: "1h" }
    );
    const reverse = tokenFor(s.school.plain.ADMIN.userId, "ADMIN", h.tenant.id);
    for (const token of [forged, reverse]) {
      const res = await request("GET", `/api/v1/users/students/${s.b.studentId}`, { as: token });
      assert.equal(res.status, 401, show(res));
    }
  });

  it("signing in with school A's code and B's account fails", async () => {
    const res = await request("POST", "/api/v1/auth/login", {
      as: null,
      body: { schoolCode: h.tenant.code, email: `admin@${s.school.domain}`, password: s.school.password }
    });
    assert.equal(res.status, 401, show(res));
  });

  it("a payment webhook for B signed with another secret settles nothing", async () => {
    const body = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_cross_school", order_id: "order_cross_school", amount: 100 } } }
    });
    const { gatewaySignature } = h.modules.gateway;
    const res = await request("POST", `/api/v1/public/payments/razorpay/${s.school.tenant.id}/webhook`, {
      as: null,
      raw: body,
      headers: { "x-razorpay-signature": gatewaySignature("school-A-secret", body) }
    });
    assert.ok([401, 404, 422].includes(res.status), show(res));
  });

  /* ---------- both schools at once ---------- */
  it("keeps the two schools apart under interleaved load", async () => {
    const bStudents = new Set((await s.school.api("GET", "/users/students?limit=100")).data.map(student => student.id));
    const calls = Array.from({ length: 40 }, (_, i) => {
      const mine = i % 2 === 0;
      return request("GET", "/api/v1/users/students?limit=100", {
        as: mine ? asA() : s.school.adminToken
      }).then(res => ({ mine, ids: res.body.data.map(student => student.id) }));
    });
    for (const { mine, ids } of await Promise.all(calls)) {
      assert.ok(
        ids.every(id => bStudents.has(id) !== mine),
        mine ? "school A's answer carried B's student" : "school B's answer carried another school's student"
      );
      if (!mine) assert.equal(ids.length, bStudents.size);
    }
  });

  it("left school B as it was", async () => {
    assert.deepEqual(await stateOfB(), s.before);
  });
});
