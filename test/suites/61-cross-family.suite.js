import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { before, describe, it } from "node:test";
import { h, request, uuid } from "../helpers/harness.js";
import { seededSchool } from "../helpers/seeded-school.js";

/* AUD-025 (TEST-004): a parent of family A and a student of family A ask for family B's child
   and family B's records on EVERY family route (enumerated from the live router, not listed
   by hand): refused (403/404) with none of B's data, writes included, and B's records are
   the same afterwards. A family route with a parameter this suite has no record for fails
   (add the record), it is never skipped. Runs on the seeded school. */

const { routes } = JSON.parse(
  execFileSync(process.execPath, [path.join(import.meta.dirname, "../helpers/route-manifest.js")], {
    maxBuffer: 64 * 1024 * 1024
  })
);

const FAMILY = ["PARENT", "STUDENT"];
/* Every route a family account can reach */
const FAMILY_ROUTES = routes.filter(r => !r.isPublic && r.permission?.roles.some(role => FAMILY.includes(role)));

/* Writes that cannot name another family's record: they act on the caller's own account or on
   school-wide data (reason given). Every other family write needs a body below. */
const OWN_ONLY = {
  "POST /api/v1/auth/logout": "ends the caller's own session",
  "PATCH /api/v1/auth/password": "changes the caller's own password",
  "POST /api/v1/me/notifications/read-all": "marks the caller's own inbox (B's inbox is checked unchanged afterwards)",
  "POST /api/v1/me/privacy/acknowledgements": "acknowledges the school's privacy notice for the caller",
  "PUT /api/v1/me/helpdesk/faqs/:faqId/vote": "a vote on a school-wide FAQ, not family data"
};

/* A valid body for each family write, so the request reaches the ownership check (a 400
   would prove nothing). Functions get the fixture. */
const BODIES = {
  "DELETE /api/v1/auth/sessions/:sessionId": () => undefined,
  "POST /api/v1/me/students/:studentId/invoices/:invoiceId/payment-orders": () => ({}),
  "POST /api/v1/me/payments/confirmations": f => f.confirmation,
  "POST /api/v1/me/homework/:homeworkId/submission": () => ({ form: { content: "Not my homework" } }),
  "POST /api/v1/me/students/:studentId/behaviour-remarks/:remarkId/acknowledgement": () => ({}),
  "PUT /api/v1/me/students/:studentId/diary/signature": f => ({ date: f.leaveDate, note: "Signed by someone else" }),
  "POST /api/v1/me/students/:studentId/leave-requests": f => ({
    fromDate: f.leaveDate,
    reasonCategory: "FAMILY",
    reason: "Applied by another family"
  }),
  "POST /api/v1/me/students/:studentId/leave-requests/:requestId/cancellation": () => ({ reason: "Not mine" }),
  "POST /api/v1/me/helpdesk/tickets": f => ({
    categoryId: f.categoryId,
    type: "QUERY",
    subject: "About someone else's child",
    description: "Raised by another family",
    studentId: f.foreign.studentId
  }),
  "POST /api/v1/me/helpdesk/tickets/:ticketId/replies": () => ({ body: "A reply from another family" }),
  "POST /api/v1/me/helpdesk/tickets/:ticketId/reopening": () => ({ reason: "Reopened by another family" }),
  "POST /api/v1/me/helpdesk/tickets/:ticketId/rating": () => ({ rating: 1 }),
  "POST /api/v1/me/helpdesk/tickets/:ticketId/withdrawal": () => ({ reason: "Withdrawn by another family" }),
  "POST /api/v1/me/helpdesk/tickets/:ticketId/attachments": () => ({ file: true }),
  "POST /api/v1/me/privacy/requests": f => ({
    type: "ACCESS",
    studentId: f.foreign.studentId,
    details: "Another family's child"
  }),
  "PUT /api/v1/me/students/:studentId/consents/:purpose": () => ({ given: false }),
  "PATCH /api/v1/me/notifications/:notificationId": () => ({ read: true }),
  "POST /api/v1/library/my-loans/:loanId/renewal": () => ({}),
  "POST /api/v1/library/my-holds": f => ({ bookId: f.bookId, borrowerUserId: f.foreignChild.userId }),
  "POST /api/v1/library/my-holds/:holdId/cancellation": () => ({})
};

/* Query strings some reads need to run at all */
const QUERIES = {
  "GET /api/v1/me/students/:studentId/report-cards/pdf": f => `examId=${f.examId}`,
  "GET /api/v1/me/students/:studentId/diary/day": f => `date=${f.today}`,
  "GET /api/v1/me/students/:studentId/diary/days": f => `from=${f.monthAgo}&to=${f.today}`,
  /* A parent names the child whose library record to show */
  "GET /api/v1/library/my-loans": f => `borrowerUserId=${f.foreignChild.userId}`,
  "GET /api/v1/library/my-fines": f => `borrowerUserId=${f.foreignChild.userId}`,
  "GET /api/v1/library/my-holds": f => `borrowerUserId=${f.foreignChild.userId}`
};

/* Parameters that are not records of a family (any value is fine) */
const NOT_FAMILY_PARAMS = {
  purpose: () => "PHOTO_INTERNAL",
  faqId: () => uuid(),
  eventId: () => uuid(),
  bookId: () => uuid(),
  ruleId: () => uuid()
};
/* Writes a role may make, where the record named in the body is replaced by the caller's own */
const OWN_INSTEAD = {
  "POST /api/v1/me/helpdesk/tickets": {
    STUDENT: "a student's ticket is always about themself: the studentId sent is ignored"
  }
};
/* Reads whose query names family B's child */
const FOREIGN_QUERY = new Set([
  "GET /api/v1/library/my-loans",
  "GET /api/v1/library/my-fines",
  "GET /api/v1/library/my-holds"
]);

const f = { foreign: {} };
const show = res => `${res.status} ${JSON.stringify(res.body ?? res.buffer.toString().slice(0, 200)).slice(0, 300)}`;
const keyOf = route => `${route.method} ${route.path}`;
const paramsOf = route => [...route.path.matchAll(/:(\w+)/g)].map(m => m[1]);

/* Everything that identifies family B's child in a response */
const leaks = res => {
  const text = res.buffer.toString("utf8");
  return f.markers.filter(marker => text.includes(marker));
};

const send = async (method, url, { as, body }) => {
  if (body?.form || body?.file) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body.form ?? {})) form.append(key, value);
    if (body.file) form.append("file", new Blob([Buffer.from("%PDF-1.4\n")], { type: "application/pdf" }), "x.pdf");
    return request(method, url, { as, form });
  }
  return request(method, url, { as, body });
};

/* B's records as B and the school see them: compared before and after the attempts */
const stateOfB = async () => {
  const { api } = f.school;
  const child = f.foreign.studentId;
  const invoice = (await api("GET", `/finance/invoices/${f.foreign.invoiceId}`)).data;
  const remark = (await api("GET", `/academics/behaviour-remarks/${f.foreign.remarkId}`)).data;
  const ticket = (await api("GET", `/helpdesk/tickets/${f.foreign.ticketId}`)).data;
  const loan = (await api("GET", `/library/loans/${f.foreign.loanId}`)).data;
  const hold = (await api("GET", `/library/holds/${f.foreign.holdId}`)).data;
  const asB = f.foreignParent.token;
  return {
    invoice: [invoice.amountPaid, invoice.balance, invoice.status, invoice.payments?.length],
    payments: (await api("GET", `/finance/payments?studentId=${child}&limit=100`)).meta.total,
    remark: remark.acknowledgedAt ?? null,
    ticket: [ticket.status, ticket.messages?.length ?? null, ticket.rating ?? null],
    tickets: (await api("GET", `/helpdesk/tickets?view=ALL&limit=100`)).data.filter(t =>
      JSON.stringify(t).includes(child)
    ).length,
    leave: (await api("GET", `/me/students/${child}/leave-requests`, asB)).data.map(r => [r.id, r.status]),
    diary: (await api("GET", `/me/students/${child}/diary/day?date=${f.today}`, asB)).data?.signature ?? null,
    consents: (await api("GET", `/me/students/${child}/consents`, asB)).data,
    unread: (await api("GET", "/me/notifications/unread-count", asB)).data,
    sessions: (await api("GET", "/auth/sessions", asB)).data.map(s => s.id),
    submissions: (await api("GET", `/academics/homework/${f.foreign.homeworkId}/submissions?limit=100`)).meta?.total,
    loan: [loan.dueDate, loan.renewalCount, loan.status],
    hold: [hold.status],
    holds: (await api("GET", `/library/holds?borrowerUserId=${f.foreignChild.userId}&limit=100`)).meta.total,
    privacyRequests: (await api("GET", `/helpdesk/tickets?view=ALL&limit=100&type=REQUEST`)).data.filter(t =>
      JSON.stringify(t).includes(child)
    ).length
  };
};

describe("cross-family: another family's child on every family route (AUD-025)", () => {
  before(async () => {
    const school = await seededSchool();
    f.school = school;
    const { api } = school;
    const account = (role, note) => {
      const found = school.accounts.find(a => a.role === role && (a.note === note || a.name === note));
      assert.ok(found, `seeded ${role} ${note}`);
      return found;
    };
    /* Family A: one child in 6-A. Family B: one child in 6-B with fees unpaid. */
    f.parent = account("PARENT", "parent of Diya Chatterjee");
    f.student = account("STUDENT", "Diya Chatterjee");
    f.foreignParent = account("PARENT", "parent of Riya Pandey");
    f.foreignChild = account("STUDENT", "Riya Pandey");
    f.ownChildId = f.student.profileId;
    const child = f.foreignChild.profileId;
    f.foreign.studentId = child;
    f.today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    f.monthAgo = new Date(Date.parse(f.today) - 30 * 86_400_000).toISOString().slice(0, 10);

    /* Online payments on (mock gateway), so B's order exists and paying it is a real attempt */
    const keys = { keyId: "rzp_test_SeedSchool", keySecret: "seed-key-secret", webhookSecret: "seed-hook-secret" };
    await api("PUT", "/finance/payment-settings", school.adminToken, keys);

    const invoices = (await api("GET", `/finance/invoices?studentId=${child}&limit=100`)).data;
    const unpaid = invoices.find(i => Number(i.balance) > 0);
    assert.ok(unpaid, "family B has an unpaid invoice");
    f.foreign.invoiceId = unpaid.id;
    const order = (
      await api("POST", `/me/students/${child}/invoices/${unpaid.id}/payment-orders`, f.foreignParent.token, {})
    ).data;
    const { gatewaySignature } = h.modules.gateway;
    f.confirmation = {
      orderId: order.orderId,
      paymentId: "pay_cross_family",
      signature: gatewaySignature(keys.keySecret, `${order.orderId}|pay_cross_family`)
    };

    /* Payments and refunds of other families (the seed's only refund is not family A's) */
    const ownChildren = new Set((await api("GET", "/me/students", f.parent.token)).data.map(c => c.id));
    const payment = (await api("GET", "/finance/payments?limit=100")).data.find(
      p => !ownChildren.has(p.studentId) && p.status === "SUCCEEDED"
    );
    f.foreign.paymentId = payment.id;
    f.foreign.refundId = (await api("GET", "/finance/refunds?limit=100")).data.find(
      r => !ownChildren.has(r.studentId)
    ).id;

    /* Homework of B's section with an attachment */
    const bSection = (await api("GET", "/me/students", f.foreignParent.token)).data[0].current.sectionId;
    const homework = (await api("GET", `/academics/homework?sectionId=${bSection}&limit=100`)).data;
    let attachment;
    for (const item of homework) {
      const detail = (await api("GET", `/academics/homework/${item.id}`)).data;
      if (detail.attachments?.length) {
        f.foreign.homeworkId = item.id;
        attachment = detail.attachments[0];
        break;
      }
    }
    assert.ok(attachment, "family B's section has homework with an attachment");
    f.foreign.fileId = attachment.id;

    /* A remark the family sees, a certificate, a leave request and a ticket of family B */
    const categories = (await api("GET", "/academics/behaviour-categories")).data;
    f.foreign.remarkId = (
      await api("POST", "/academics/behaviour-remarks", school.adminToken, {
        studentId: child,
        occurredOn: f.today,
        kind: "APPRECIATION",
        categoryId: categories.find(c => c.polarity === "POSITIVE").id,
        remark: "Helped a classmate"
      })
    ).data.id;
    f.foreign.certificateId = (
      await api("POST", "/academics/certificates", school.adminToken, {
        type: "BONAFIDE",
        studentId: child,
        inputs: { purpose: "Bank account" }
      })
    ).data.id;
    const until = new Date(Date.parse(f.today) + 20 * 86_400_000).toISOString().slice(0, 10);
    f.leaveDate = (
      await api("GET", `/academics/calendar/working-days?from=${f.today}&to=${until}`)
    ).data.workingDays[0];
    f.foreign.requestId = (
      await api("POST", `/me/students/${child}/leave-requests`, f.foreignParent.token, {
        fromDate: f.leaveDate,
        reasonCategory: "ILLNESS",
        reason: "Fever"
      })
    ).data.id;
    f.categoryId = (await api("GET", "/me/helpdesk/categories", f.foreignParent.token)).data[0].id;
    f.foreign.ticketId = (
      await api("POST", "/me/helpdesk/tickets", f.foreignParent.token, {
        categoryId: f.categoryId,
        type: "QUERY",
        subject: "Bus timing",
        description: "When does the bus reach our stop?",
        studentId: child
      })
    ).data.id;

    /* An admit card of an exam (any card that is not family A's) */
    const exams = (await api("GET", "/academics/exams?limit=100")).data;
    f.examId = exams.find(e => e.resultsPublishedAt)?.id ?? exams[0].id;
    for (const exam of exams) {
      await api("POST", `/academics/exams/${exam.id}/admit-cards`, school.adminToken, {}).catch(() => null);
      const cards = await api("GET", `/academics/exams/${exam.id}/admit-cards`).catch(() => ({ data: [] }));
      const card = cards.data.find(c => !ownChildren.has(c.studentId));
      if (card) {
        f.foreign.admitCardId = card.id;
        break;
      }
    }
    assert.ok(f.foreign.admitCardId, "an admit card of another family");

    /* B's inbox, a session of B's parent, library records of other borrowers */
    f.foreign.notificationId = (await api("GET", "/me/notifications?limit=1", f.foreignParent.token)).data[0].id;
    const login = await fetch(`${h.base}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ schoolCode: "SEED", email: f.foreignParent.email, password: school.password })
    });
    assert.ok(login.ok, `B signs in: ${login.status}`);
    f.foreign.sessionId = (await api("GET", "/auth/sessions", f.foreignParent.token)).data[0].id;
    const ownUsers = new Set([f.parent.userId, f.student.userId]);
    f.foreign.loanId = (await api("GET", "/library/loans?limit=100")).data.find(
      l => !ownUsers.has(l.borrowerUserId) && l.status === "ISSUED"
    ).id;
    f.foreign.holdId = (await api("GET", "/library/holds?limit=100")).data.find(
      x => !ownUsers.has(x.borrowerUserId)
    ).id;
    f.bookId = (await api("GET", "/library/books?limit=1")).data[0].id;

    const bChild = (await api("GET", `/users/students/${child}`)).data;
    f.markers = [child, bChild.admissionNumber, f.foreign.ticketId, f.foreign.requestId, f.foreign.certificateId];
    f.before = await stateOfB();
  });

  it("enumerates the family routes from the router", () => {
    assert.ok(FAMILY_ROUTES.length >= 70, `only ${FAMILY_ROUTES.length} family routes found`);
    const portal = FAMILY_ROUTES.filter(r => r.path.startsWith("/api/v1/me/"));
    assert.ok(portal.length >= 50, `only ${portal.length} /me routes found`);
  });

  it("has a record for every parameter and a body for every write (a new family route must add one)", () => {
    const known = new Set([...Object.keys(f.foreign), ...Object.keys(NOT_FAMILY_PARAMS)]);
    const missing = [];
    for (const route of FAMILY_ROUTES) {
      for (const name of paramsOf(route)) if (!known.has(name)) missing.push(`${keyOf(route)}: no record for :${name}`);
      if (route.method !== "GET" && !OWN_ONLY[keyOf(route)] && !BODIES[keyOf(route)])
        missing.push(`${keyOf(route)}: no body`);
    }
    assert.deepEqual(missing, []);
  });

  for (const route of FAMILY_ROUTES) {
    const key = keyOf(route);
    if (OWN_ONLY[key]) continue;
    const names = paramsOf(route);

    for (const attacker of ["parent", "student"]) {
      const role = attacker === "parent" ? "PARENT" : "STUDENT";
      /* Variants: everything B's; and, with a child in the path, the caller's own child with B's record */
      const variants = [{ label: "B's child and B's records", own: false }];
      if (names.includes("studentId") && names.some(name => name !== "studentId" && !NOT_FAMILY_PARAMS[name]))
        variants.push({ label: "own child in the path, B's record", own: true });

      for (const variant of variants) {
        const title = names.length
          ? `${key}: ${role} of family A, ${variant.label} → refused, nothing of B`
          : `${key}: ${role} of family A → nothing of B`;
        it(title, async () => {
          const values = {
            ...Object.fromEntries(Object.entries(NOT_FAMILY_PARAMS).map(([k, v]) => [k, v()])),
            ...f.foreign,
            ...(variant.own && { studentId: f.ownChildId })
          };
          let url = route.path.replace(/:(\w+)/g, (_, name) => values[name]);
          if (QUERIES[key]) url += `?${QUERIES[key](f)}`;
          const as = f[attacker].token;
          const body = route.method === "GET" ? undefined : BODIES[key](f);
          const res = await send(route.method, url, { as, body });
          const where = `${role} ${route.method} ${url}: ${show(res)}`;

          const allowedRole = route.permission.roles.includes(role);
          const namesFamilyRecord = names.some(name => !NOT_FAMILY_PARAMS[name]);
          const bodyNamesB = route.method !== "GET" && !names.length;
          if (!allowedRole) {
            assert.equal(res.status, 403, `the role may not call it: ${where}`);
          } else if (OWN_INSTEAD[key]?.[role]) {
            assert.ok(res.status < 300, where);
            assert.ok(JSON.stringify(res.body).includes(f.ownChildId), `about the caller's own child: ${where}`);
          } else if (namesFamilyRecord || bodyNamesB || FOREIGN_QUERY.has(key)) {
            assert.ok([403, 404].includes(res.status), `expected 403/404: ${where}`);
          } else {
            /* Lists of the caller's own things */
            assert.ok(res.status < 500, where);
          }
          assert.deepEqual(leaks(res), [], `family B's data in the answer: ${where}`);
        });
      }
    }
  }

  it("left every record of family B as it was", async () => {
    assert.deepEqual(await stateOfB(), f.before);
  });
});
