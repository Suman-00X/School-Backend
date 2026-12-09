import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { h, world, request, get, post, patch, del, person, settleJobs, tokenFor, waitFor } from "../helpers/harness.js";

/* helpdesk (categories, tickets, FAQs, reports) and portal/helpdesk: anyone raises a ticket in
   a category their role may use; the category's handlers work it. office and accountant handle
   Fees & payments, teacher Bullying & safety, teacher2 Transport and Library; the helpdesk
   manager (09b) and admins see everything and set it up; only admins create and remove
   categories. No SLA (D-89). mother is s1's parent (s3 is not her child); teacher is class
   teacher of 1-A (s1's section), not of 2-A (s3's). */

const HD = "/api/v1/helpdesk";
const MY = `${HD}/me`;
const PORTAL = "/api/v1/me/helpdesk";
const PDF = Buffer.from("%PDF-1.4\n%helpdesk receipt\n");

const t = {};
const as = token => ({ as: token });
const inbox = async token => (await get("/api/v1/me/notifications?limit=100&type=HELPDESK", { as: token })).data;
const raise = (body, token = h.tokens.mother, base = PORTAL) =>
  request("POST", `${base}/tickets`, {
    as: token,
    body: { type: "QUERY", subject: "A question", description: "Some details", ...body }
  });
const upload = (
  url,
  { token, bytes = PDF, type = "application/pdf", name = "receipt.pdf", messageId, headers } = {}
) => {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  if (messageId) form.append("messageId", messageId);
  return request("POST", url, { as: token, form, headers });
};
const category = name => t.categories.find(c => c.name === name);
const staffView = (id, token = h.tokens.admin) => get(`${HD}/tickets/${id}`, as(token));
const ownView = (id, token = h.tokens.mother) => get(`${PORTAL}/tickets/${id}`, as(token));
const setStatus = (id, body, token = h.tokens.office) =>
  request("PUT", `${HD}/tickets/${id}/status`, { as: token, body });
/* SLA disabled (D-89): never in a response */
const SLA_FIELDS = [
  "firstResponseDueAt",
  "resolutionDueAt",
  "firstRespondedAt",
  "onHoldSince",
  "sla",
  "firstResponseHours",
  "resolutionHours"
];
const assertNoSla = (body, what) => {
  const text = JSON.stringify(body);
  for (const field of SLA_FIELDS) assert.ok(!text.includes(`"${field}"`), `${what} carries ${field}`);
};
/* Nothing of the mother's identity in a body */
const assertNoMother = (body, what) => {
  const text = JSON.stringify(body);
  assert.ok(!text.includes(t.motherUserId), `${what} carries the anonymous raiser's id`);
  assert.ok(!text.includes("Fmother"), `${what} carries the anonymous raiser's name`);
};

describe("Helpdesk", () => {
  it("seeds the default categories; admins and the helpdesk manager create them, only admins remove them", async () => {
    t.motherUserId = (await get(`/api/v1/users/parents/${world.motherId}`)).data.userId;
    const nobody = await post("/api/v1/users/staff", { role: "STAFF", user: person("hdnobody") });
    h.tokens.hdNobody = tokenFor(nobody.data.userId, "STAFF");

    t.categories = (await get(`${HD}/categories`)).data;
    assert.equal(t.categories.length, 11);
    assert.equal(t.categories[0].name, "Fees & payments");
    assert.equal(category("Staff conduct").allowAnonymous, true);
    assert.deepEqual(category("HR & payroll").raiserGroups, ["TEACHER", "STAFF"]);
    assert.deepEqual(category("Fees & payments").handlers, []);
    assertNoSla(t.categories, "the categories");
    /* Teachers read them (the queue's filter); only managers change them */
    assert.equal((await get(`${HD}/categories`, as(h.tokens.teacher))).data.length, 11);
    assert.equal((await request("POST", `${HD}/categories`, { as: h.tokens.teacher, body: {} })).status, 403);
    assert.equal((await request("GET", `${HD}/categories`, as(h.tokens.mother))).status, 403);

    const library = await post(
      `${HD}/categories`,
      {
        name: "Library",
        raiserGroups: ["PARENT", "STUDENT", "STUDENT"],
        handlerIds: [world.teacher2.userId]
      },
      as(h.tokens.admin)
    );
    assert.equal(library.message, "Helpdesk category created successfully");
    assert.deepEqual(library.data.raiserGroups, ["PARENT", "STUDENT"]);
    assert.equal(library.data.allowAnonymous, false);
    assert.equal(library.data.sortOrder, 12);
    assert.deepEqual(
      library.data.handlers.map(u => u.id),
      [world.teacher2.userId]
    );
    t.library = library.data;
    assertNoSla(library, "a new category");
    /* The principal creates none; only an administrator removes one, not even the helpdesk
       manager (who creates them: owner decision 2026-12-05, checked with the manager's access below) */
    const refused = await request("POST", `${HD}/categories`, {
      as: h.tokens.principal,
      body: { name: "Canteen", raiserGroups: ["PARENT"] }
    });
    assert.equal(refused.status, 403);
    for (const token of [h.tokens.helpdeskManager, h.tokens.principal]) {
      assert.equal((await request("DELETE", `${HD}/categories/${t.library.id}`, as(token))).status, 403);
    }
    assert.equal(
      (
        await request("PATCH", `${HD}/categories/${t.library.id}`, {
          as: h.tokens.principal,
          body: { isEnabled: true }
        })
      ).status,
      403
    );

    const dup = await request("POST", `${HD}/categories`, { body: { name: "  library ", raiserGroups: ["PARENT"] } });
    assert.equal(dup.status, 409);
    const parentHandler = await request("PATCH", `${HD}/categories/${t.library.id}`, {
      as: h.tokens.helpdeskManager,
      body: { handlerIds: [t.motherUserId] }
    });
    assert.equal(parentHandler.status, 422);
    assert.match(parentHandler.body.message, /active staff or teachers/);

    /* The helpdesk manager sets up the handlers */
    await patch(
      `${HD}/categories/${category("Fees & payments").id}`,
      { handlerIds: [world.office.userId, world.accountant.userId] },
      as(h.tokens.helpdeskManager)
    );
    await patch(`${HD}/categories/${category("Bullying & safety").id}`, { handlerIds: [world.teacher.userId] });
    const transport = await patch(`${HD}/categories/${category("Transport").id}`, {
      handlerIds: [world.teacher2.userId],
      description: ""
    });
    assert.equal(transport.data.description, null);
    assert.deepEqual(
      transport.data.handlers.map(u => u.id),
      [world.teacher2.userId]
    );

    /* Reorder: Library first, the rest keep their order after it */
    const order = await request("PUT", `${HD}/categories/order`, {
      as: h.tokens.helpdeskManager,
      body: { categoryIds: [t.library.id] }
    });
    assert.equal(order.status, 200);
    assert.deepEqual(
      order.body.data.slice(0, 2).map(c => c.name),
      ["Library", "Fees & payments"]
    );
    t.categories = order.body.data;
    const options = (await get(`${HD}/categories/handler-options`, as(h.tokens.helpdeskManager))).data;
    assert.ok(options.some(o => o.id === world.teacher.userId) && !options.some(o => o.id === t.motherUserId));
    /* The principal can be a category's handler */
    assert.ok(options.some(o => o.id === world.principal.userId));
  });

  it("gives the helpdesk manager the whole module; the principal is not a manager by role", async () => {
    const manager = h.tokens.helpdeskManager;
    assert.equal((await get(`${HD}/tickets`, as(manager))).meta.scope.manager, true);
    assert.equal((await request("GET", `${HD}/reports/summary`, as(manager))).status, 200);
    assert.equal((await request("GET", `${HD}/activity`, as(manager))).status, 200);
    assert.equal((await request("GET", `${HD}/faqs`, as(manager))).status, 200);
    const access = (await get("/api/v1/administration/access/me/access?module=helpdesk", as(manager))).data;
    const keys = access.modules.flatMap(m => m.resources.flatMap(r => r.permissions.map(p => p.key)));
    assert.equal(access.modules[0].owner, true);
    for (const key of [
      "helpdesk.tickets.manage",
      "helpdesk.categories.manage",
      "helpdesk.faqs.manage",
      "helpdesk.reports.read",
      "helpdesk.activity.read"
    ]) {
      assert.ok(keys.includes(key), key);
    }
    /* Owner decision 2026-12-05: the helpdesk manager creates categories; removing stays ADMIN's */
    assert.ok(keys.includes("helpdesk.categories.create"));
    assert.ok(!keys.includes("helpdesk.categories.remove"));
    const made = await post(
      `${HD}/categories`,
      { name: "Lost and found", raiserGroups: ["PARENT", "STUDENT"] },
      as(manager)
    );
    assert.equal(made.data.name, "Lost and found");
    assert.equal((await request("DELETE", `${HD}/categories/${made.data.id}`, as(manager))).status, 403);
    await del(`${HD}/categories/${made.data.id}`);

    const principal = h.tokens.principal;
    const queue = await get(`${HD}/tickets`, as(principal));
    assert.deepEqual(queue.meta.scope, { manager: false, categoryIds: [] });
    assert.equal((await request("GET", `${HD}/reports/summary`, as(principal))).status, 403);
    assert.equal((await request("GET", `${HD}/faqs`, as(principal))).status, 403);
  });

  it("shows each raiser the categories their role may use", async () => {
    const names = list => list.map(c => c.name);
    const mother = names((await get(`${PORTAL}/categories`, as(h.tokens.mother))).data);
    assert.ok(mother.includes("Fees & payments") && mother.includes("Library") && !mother.includes("HR & payroll"));
    const student = names((await get(`${PORTAL}/categories`, as(h.tokens.student1))).data);
    assert.ok(student.includes("Fees & payments"));
    const teacher = (await get(`${MY}/categories`, as(h.tokens.teacher))).data;
    assert.ok(names(teacher).includes("HR & payroll") && !names(teacher).includes("Fees & payments"));
    /* Raisers never see the handlers */
    assert.equal(teacher[0].handlers, undefined);
    /* Employees raise at /helpdesk/me, families in the portal */
    assert.equal((await request("GET", `${MY}/categories`, as(h.tokens.mother))).status, 403);
    assert.equal((await request("GET", `${PORTAL}/categories`, as(h.tokens.teacher))).status, 403);
  });

  it("raises tickets: a parent about their own child, a student about themselves, a teacher", async () => {
    const fees = await raise({
      categoryId: category("Fees & payments").id,
      type: "COMPLAINT",
      priority: "HIGH",
      subject: "Charged twice for the bus fee",
      description: "The July bus fee was taken twice from my card.",
      studentId: world.s1.id
    });
    assert.equal(fees.status, 201, JSON.stringify(fees.body));
    t.fees = fees.body.data;
    assert.match(t.fees.ticketNumber, /^HD-\d{4}$/);
    assert.equal(fees.body.message, `Ticket ${t.fees.ticketNumber} raised; the Fees & payments team will reply here`);
    assert.equal(t.fees.status, "OPEN");
    assert.equal(t.fees.priority, "HIGH");
    assert.equal(t.fees.student.id, world.s1.id);
    assert.equal(t.fees.canWithdraw, true);
    assert.equal(t.fees.canReopen, false);
    assertNoSla(fees.body, "the raised ticket");
    assert.deepEqual(
      t.fees.timeline.map(e => e.kind),
      ["CREATED"]
    );

    assert.equal((await raise({ categoryId: category("Fees & payments").id, studentId: world.s3.id })).status, 404);
    const hr = await raise({ categoryId: category("HR & payroll").id });
    assert.equal(hr.status, 422);
    assert.match(hr.body.message, /can't raise tickets in HR & payroll/);
    const anonymousFees = await raise({ categoryId: category("Fees & payments").id, isAnonymous: true });
    assert.equal(anonymousFees.status, 422);
    assert.match(anonymousFees.body.message, /does not take anonymous tickets/);
    assert.equal((await raise({ categoryId: category("Fees & payments").id, type: "RANT" })).status, 400);
    assert.equal((await raise({ categoryId: category("Fees & payments").id, subject: " " })).status, 400);

    /* A student's ticket is about themselves, whatever they send */
    const bus = await raise(
      { categoryId: category("Transport").id, subject: "Bus 4 comes late", studentId: world.s3.id },
      h.tokens.student1
    );
    assert.equal(bus.status, 201);
    assert.equal(bus.body.data.student.id, world.s1.id);
    t.bus = bus.body.data;
    t.bus2 = (
      await raise(
        { categoryId: category("Transport").id, subject: "Lost my water bottle on the bus" },
        h.tokens.student1
      )
    ).body.data;

    const payslip = await raise(
      { categoryId: category("HR & payroll").id, type: "REQUEST", subject: "Payslip for June is missing" },
      h.tokens.teacher,
      MY
    );
    assert.equal(payslip.status, 201);
    assert.equal(payslip.body.data.student, null);
    t.payslip = payslip.body.data;
    const numbers = [t.fees, t.bus, t.bus2, t.payslip].map(x => Number(x.ticketNumber.slice(3)));
    assert.deepEqual(numbers, [numbers[0], numbers[0] + 1, numbers[0] + 2, numbers[0] + 3]);
  });

  it("keeps an anonymous raiser's identity from handlers, admins, notices and the audit trail", async () => {
    const bullying = category("Bullying & safety").id;
    const named = await raise({ categoryId: bullying, type: "GRIEVANCE", isAnonymous: true, studentId: world.s1.id });
    assert.equal(named.status, 422);
    assert.match(named.body.message, /can't name a student/);

    const res = await raise({
      categoryId: bullying,
      type: "GRIEVANCE",
      priority: "URGENT",
      isAnonymous: true,
      subject: "Older boys pick on children at the gate",
      description: "Every evening near the main gate."
    });
    assert.equal(res.status, 201);
    t.anon = res.body.data;
    assert.equal(t.anon.isAnonymous, true);
    /* AUD-141: the row stores no raiser; the raiser follows it with the follow-up token, given once */
    assert.match(t.anon.reporterToken, /^[A-Za-z0-9_-]{43}$/);
    t.followUp = { "x-helpdesk-follow-up": t.anon.reporterToken };
    const [row] = (
      await h.pool.query("SELECT raised_by, reporter_token_hash FROM helpdesk_tickets WHERE id = $1", [t.anon.id])
    ).rows;
    assert.equal(row.raised_by, null);
    assert.equal(row.reporter_token_hash, createHash("sha256").update(t.anon.reporterToken).digest("hex"));
    const withToken = await get(`${PORTAL}/tickets`, { as: h.tokens.mother, headers: t.followUp });
    const listed = withToken.data.find(x => x.id === t.anon.id);
    assert.ok(listed, "listed with its token");
    assert.equal(listed.reporterToken, undefined, "the token is given only once");
    assert.ok(!(await get(`${PORTAL}/tickets`, as(h.tokens.mother))).data.some(x => x.id === t.anon.id));
    assert.equal((await request("GET", `${PORTAL}/tickets/${t.anon.id}`, as(h.tokens.mother))).status, 404);
    const badToken = { "x-helpdesk-follow-up": `${"A".repeat(43)}, not-a-token` };
    assert.equal(
      (await request("GET", `${PORTAL}/tickets/${t.anon.id}`, { as: h.tokens.mother, headers: badToken })).status,
      404
    );

    const reply = await request("POST", `${PORTAL}/tickets/${t.anon.id}/replies`, {
      as: h.tokens.mother,
      headers: t.followUp,
      body: { body: "It happened again today." }
    });
    assert.equal(reply.status, 201);
    const file = await upload(`${PORTAL}/tickets/${t.anon.id}/attachments`, {
      token: h.tokens.mother,
      headers: t.followUp,
      messageId: reply.body.data.messages.at(-1).id
    });
    assert.equal(file.status, 201, JSON.stringify(file.body));
    assert.equal(file.body.data.uploadedBy, undefined);
    /* Nothing in the database links her to it: the ticket, her reply, the timeline, the file */
    const linked = await h.pool.query(
      `SELECT 'ticket' AS what FROM helpdesk_tickets WHERE id = $1 AND raised_by IS NOT NULL
       UNION ALL SELECT 'reply' FROM helpdesk_ticket_messages WHERE ticket_id = $1 AND author_id = $2
       UNION ALL SELECT 'event' FROM helpdesk_ticket_events WHERE ticket_id = $1 AND actor_id = $2`,
      [t.anon.id, t.motherUserId]
    );
    assert.deepEqual(linked.rows, []);
    assert.equal(
      await h
        .model("StoredFile")
        .countDocuments({ ownerId: reply.body.data.messages.at(-1).id, uploadedBy: t.motherUserId }),
      0
    );

    /* The handler, the helpdesk manager and an admin: list, detail, search */
    for (const token of [h.tokens.teacher, h.tokens.helpdeskManager, h.tokens.admin]) {
      const list = await get(`${HD}/tickets?view=OPEN&limit=100`, as(token));
      const row = list.data.find(x => x.id === t.anon.id);
      assert.ok(row, "visible to the handler and managers");
      assert.equal(row.raiser, null);
      assert.equal(row.raisedBy, null);
      assert.equal(row.raiserGroup, null);
      assertNoMother(row, "the queue row");
      const detail = await staffView(t.anon.id, token);
      assertNoMother(detail, "the ticket detail");
      const raiserMessage = detail.data.messages.find(m => m.byRaiser);
      assert.equal(raiserMessage.author, null);
      assert.equal(raiserMessage.authorId, null);
      assert.equal(raiserMessage.attachments.length, 1);
      assert.equal(detail.data.timeline[0].actor, null);
      const search = await get(`${HD}/tickets?q=Fmother`, as(token));
      assert.ok(!search.data.some(x => x.id === t.anon.id));
    }

    /* The handler's notice says "anonymously" and carries no raiser */
    await settleJobs();
    const notes = (await inbox(h.tokens.teacher)).filter(n => n.data?.ticketId === t.anon.id);
    assert.ok(
      notes.some(n => n.title.startsWith(`New ticket ${t.anon.ticketNumber}`) && /raised anonymously/.test(n.body))
    );
    assert.ok(
      notes.some(n => n.title === `New reply on ticket ${t.anon.ticketNumber}` && /^The raiser replied/.test(n.body))
    );
    for (const note of notes) assertNoMother(note, "a notice");

    /* Nothing the raiser did on it is in the audit trail; their named ticket is. Entries are
       written just after each response; hers on the anonymous ticket were sent a dozen
       requests and a job run ago, so once the named ticket's entry is there, theirs would be */
    await waitFor(
      async () => (await h.modules.AuditLog.countDocuments({ userId: t.motherUserId, entityId: t.fees.id })) >= 1,
      { message: "her named ticket's audit entry" }
    );
    assert.equal(await h.modules.AuditLog.countDocuments({ userId: t.motherUserId, path: new RegExp(t.anon.id) }), 0);
    assert.equal(await h.modules.AuditLog.countDocuments({ userId: t.motherUserId, entityId: t.anon.id }), 0);
    const activity = await get(`${HD}/activity?limit=100`);
    assertNoMother(
      activity.data.filter(e => JSON.stringify(e).includes(t.anon.id)),
      "the activity log"
    );
  });

  it("shows handlers only their categories; the helpdesk manager and admins everything", async () => {
    const ids = list => list.data.map(x => x.id);
    const office = await get(`${HD}/tickets?limit=100`, as(h.tokens.office));
    assert.ok(ids(office).includes(t.fees.id));
    assert.ok(!ids(office).includes(t.bus.id) && !ids(office).includes(t.anon.id));
    assert.deepEqual(office.meta.scope, { manager: false, categoryIds: [category("Fees & payments").id] });
    assert.equal((await request("GET", `${HD}/tickets/${t.bus.id}`, as(h.tokens.office))).status, 404);

    const teacher2 = await get(`${HD}/tickets?limit=100`, as(h.tokens.teacher2));
    assert.ok(ids(teacher2).includes(t.bus.id) && !ids(teacher2).includes(t.fees.id));

    const manager = await get(`${HD}/tickets?limit=100`, as(h.tokens.helpdeskManager));
    for (const id of [t.fees.id, t.bus.id, t.payslip.id, t.anon.id]) assert.ok(ids(manager).includes(id));
    assert.equal(manager.meta.scope.manager, true);
    assert.ok(manager.meta.counts.unassigned >= 5);
    assert.deepEqual(Object.keys(manager.meta.counts).sort(), ["mine", "open", "unassigned"]);
    assertNoSla(manager, "the queue");
    /* SLA disabled (D-89): no overdue view */
    assert.equal((await request("GET", `${HD}/tickets?view=OVERDUE`, as(h.tokens.helpdeskManager))).status, 400);

    /* An employee who handles nothing sees an empty queue; families no queue at all */
    const nobody = await get(`${HD}/tickets`, as(h.tokens.hdNobody));
    assert.equal(nobody.data.length, 0);
    assert.deepEqual(nobody.meta.scope, { manager: false, categoryIds: [] });
    assert.equal((await request("GET", `${HD}/tickets`, as(h.tokens.mother))).status, 403);
    /* The raiser's own list never shows others' tickets */
    assert.ok(!ids(await get(`${PORTAL}/tickets`, as(h.tokens.mother))).includes(t.bus.id));
    assert.equal((await request("GET", `${PORTAL}/tickets/${t.bus.id}`, as(h.tokens.mother))).status, 404);

    /* New tickets went to the category's handlers, named; HR & payroll has none: the helpdesk
       managers and admins (not the principal) */
    await settleJobs();
    const feeNotes = (await inbox(h.tokens.office)).filter(n => n.data?.ticketId === t.fees.id);
    assert.ok(feeNotes.some(n => /raised by Fmother Lmother \(parent\)/.test(n.body)));
    assert.ok((await inbox(h.tokens.helpdeskManager)).some(n => n.data?.ticketId === t.payslip.id));
    assert.ok(!(await inbox(h.tokens.principal)).some(n => n.data?.ticketId === t.payslip.id));
  });

  it("assigns to handlers and keeps internal notes from the raiser", async () => {
    const assign = (id, assigneeId, token = h.tokens.office) =>
      request("PUT", `${HD}/tickets/${id}/assignment`, { as: token, body: { assigneeId } });
    const mine = await assign(t.fees.id, world.office.userId);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.message, "Ticket assigned to you");
    assert.equal(mine.body.data.assignee.id, world.office.userId);
    assert.deepEqual(
      mine.body.data.handlers.map(x => x.id).sort(),
      [world.office.userId, world.accountant.userId].sort()
    );
    const outsider = await assign(t.fees.id, world.teacher.userId);
    assert.equal(outsider.status, 422);
    assert.match(outsider.body.message, /Only handlers of Fees & payments/);
    const other = await assign(t.fees.id, world.accountant.userId);
    assert.equal(other.body.message, "Ticket assigned to Faccountant Laccountant");
    await assign(t.fees.id, world.office.userId);
    await settleJobs();
    assert.ok(
      (await inbox(h.tokens.accountant)).some(n => n.title === `Ticket ${t.fees.ticketNumber} assigned to you`)
    );
    assert.equal((await get(`${HD}/tickets?view=MINE`, as(h.tokens.office))).data[0].id, t.fees.id);
    assert.ok(
      mine.body.data.assignable.every(x => x.handler),
      "a handler may assign only handlers"
    );

    /* HR & payroll has no handlers yet: a helpdesk manager takes it, or gives it to any employee */
    const payslip = await get(`${HD}/tickets/${t.payslip.id}`, as(h.tokens.helpdeskManager));
    assert.equal(payslip.data.handlers.length, 0);
    const me = payslip.data.assignable.find(x => x.id === world.helpdeskManager.userId);
    assert.equal(me?.handler, false);
    const taken = await assign(t.payslip.id, world.helpdeskManager.userId, h.tokens.helpdeskManager);
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.equal(taken.body.message, "Ticket assigned to you");
    const given = await assign(t.payslip.id, world.teacher.userId, h.tokens.helpdeskManager);
    assert.equal(given.status, 200);
    assert.equal(given.body.data.assignee.id, world.teacher.userId);
    assert.equal(
      (await get(`${HD}/tickets/${t.payslip.id}`, as(h.tokens.teacher))).data.id,
      t.payslip.id,
      "the assignee sees it"
    );
    assert.equal(
      (await assign(t.payslip.id, world.s1.userId, h.tokens.helpdeskManager)).status,
      422,
      "never a student"
    );
    await assign(t.payslip.id, null, h.tokens.helpdeskManager);

    const note = await request("POST", `${HD}/tickets/${t.fees.id}/replies`, {
      as: h.tokens.office,
      body: { body: "Bank statement shows one debit only; checking the gateway", internal: true }
    });
    assert.equal(note.status, 201);
    assert.equal(note.body.message, "Internal note added; the raiser does not see it");
    assert.equal(note.body.data.status, "OPEN");

    const publicReply = await request("POST", `${HD}/tickets/${t.fees.id}/replies`, {
      as: h.tokens.office,
      body: { body: "We are checking with the payment gateway." }
    });
    assert.equal(publicReply.body.data.status, "IN_PROGRESS");
    assertNoSla(publicReply.body, "the ticket after a reply");
    assert.equal(publicReply.body.data.messages.filter(m => m.isInternal).length, 1);

    const own = await ownView(t.fees.id);
    assert.ok(!JSON.stringify(own).includes("gateway;") && !JSON.stringify(own).includes("Bank statement"));
    assert.deepEqual(
      own.data.messages.map(m => m.body),
      ["We are checking with the payment gateway."]
    );
    assert.deepEqual(own.data.messages[0].author, { firstName: "Foffice", lastName: "Loffice" });
    /* Assignment is internal; the automatic move to in progress is public */
    assert.deepEqual(
      own.data.timeline.map(e => e.kind),
      ["CREATED", "STATUS_CHANGED"]
    );
    assert.ok((await staffView(t.fees.id)).data.timeline.some(e => e.kind === "ASSIGNED"));
    await settleJobs();
    assert.ok((await inbox(h.tokens.mother)).some(n => n.title === `Reply on your ticket ${t.fees.ticketNumber}`));

    const priority = await patch(`${HD}/tickets/${t.fees.id}`, { priority: "URGENT" }, as(h.tokens.office));
    assert.equal(priority.data.priority, "URGENT");
    assert.ok(priority.data.timeline.some(e => e.kind === "PRIORITY_CHANGED" && e.details.from === "HIGH"));
  });

  it("moves through on hold, resolved and reopened; the raiser rates it once", async () => {
    assert.equal((await setStatus(t.fees.id, { status: "ON_HOLD" })).status, 400);
    const hold = await setStatus(t.fees.id, { status: "ON_HOLD", note: "Please send the card statement for July." });
    assert.equal(hold.status, 200);
    assert.equal(hold.body.data.status, "ON_HOLD");
    assertNoSla(hold.body, "a ticket on hold");
    await settleJobs();
    assert.ok(
      (await inbox(h.tokens.mother)).some(
        n => n.title === `Your ticket ${t.fees.ticketNumber} needs your reply` && /card statement/.test(n.body)
      )
    );

    /* The raiser's answer takes it back to the handlers */
    const answer = await request("POST", `${PORTAL}/tickets/${t.fees.id}/replies`, {
      as: h.tokens.mother,
      body: { body: "Statement attached." }
    });
    assert.equal(answer.body.data.status, "IN_PROGRESS");
    await settleJobs();
    assert.ok((await inbox(h.tokens.office)).some(n => n.title === `New reply on ticket ${t.fees.ticketNumber}`));

    assert.equal((await setStatus(t.fees.id, { status: "RESOLVED" })).status, 400);
    const resolved = await setStatus(t.fees.id, { status: "RESOLVED", note: "The second debit was refunded today." });
    assert.equal(resolved.body.message, "Ticket resolved; the raiser is told and can reopen it within 7 days");
    assert.deepEqual(resolved.body.data.nextStatuses, ["IN_PROGRESS", "CLOSED"]);
    const own = (await ownView(t.fees.id)).data;
    assert.equal(own.resolutionNote, "The second debit was refunded today.");
    assert.equal(own.canReopen, true);
    assert.equal(own.canRate, true);
    assert.equal(own.canReply, false);
    assert.ok(Math.abs(new Date(own.reopenUntil) - new Date(own.resolvedAt) - 7 * 86_400_000) < 1000);
    assert.ok(
      own.timeline.some(e => e.kind === "STATUS_CHANGED" && e.details.note === "The second debit was refunded today.")
    );
    const late = await request("POST", `${PORTAL}/tickets/${t.fees.id}/replies`, {
      as: h.tokens.mother,
      body: { body: "x" }
    });
    assert.equal(late.status, 409);
    assert.match(late.body.message, /Reopen it/);

    const reopen = await request("POST", `${PORTAL}/tickets/${t.fees.id}/reopening`, {
      as: h.tokens.mother,
      body: { reason: "The refund has not arrived." }
    });
    assert.equal(reopen.status, 200);
    assert.equal(reopen.body.data.status, "REOPENED");
    assert.equal(reopen.body.data.reopenCount, 1);
    assert.equal(reopen.body.data.resolutionNote, null);
    await settleJobs();
    assert.ok((await inbox(h.tokens.office)).some(n => n.title === `Ticket ${t.fees.ticketNumber} reopened`));
    assert.equal(
      (await request("POST", `${PORTAL}/tickets/${t.fees.id}/rating`, { as: h.tokens.mother, body: { rating: 4 } }))
        .status,
      409
    );

    await setStatus(t.fees.id, { status: "RESOLVED", note: "The bank confirmed the refund." });
    const rate = (body, token = h.tokens.mother) =>
      request("POST", `${PORTAL}/tickets/${t.fees.id}/rating`, { as: token, body });
    assert.equal((await rate({ rating: 6 })).status, 400);
    assert.equal((await rate({ rating: 5 }, h.tokens.student1)).status, 404);
    const rated = await rate({ rating: 5, comment: "Quick and kind" });
    assert.equal(rated.status, 200);
    assert.equal(rated.body.message, "Thank you for your feedback");
    assert.equal(rated.body.data.rating, 5);
    assert.equal(rated.body.data.canRate, false);
    assert.equal((await rate({ rating: 1 })).status, 409);

    /* Past the reopen window: no reopening; the hourly job closes it */
    await h.pool.query(
      `UPDATE helpdesk_tickets SET resolved_at = now() - interval '8 days', created_at = now() - interval '9 days' WHERE id = $1`,
      [t.fees.id]
    );
    const stale = await request("POST", `${PORTAL}/tickets/${t.fees.id}/reopening`, {
      as: h.tokens.mother,
      body: { reason: "Again" }
    });
    assert.equal(stale.status, 422);
    assert.match(stale.body.message, /reopened for 7 days/);
    await h.modules.jobs.enqueue("helpdesk.autoClose", { tenantId: h.tenant.id });
    await settleJobs();
    const closed = (await ownView(t.fees.id)).data;
    assert.equal(closed.status, "CLOSED");
    assert.equal(closed.timeline.at(-1).kind, "AUTO_CLOSED");
    assert.equal(closed.rating, 5);
    assert.equal((await setStatus(t.fees.id, { status: "IN_PROGRESS" })).status, 409);
  });

  it("lets the raiser withdraw an open ticket, and closing without resolving needs a reason", async () => {
    const withdraw = token =>
      request("POST", `${PORTAL}/tickets/${t.bus2.id}/withdrawal`, { as: token, body: { reason: "Found it" } });
    assert.equal((await withdraw(h.tokens.mother)).status, 404);
    const done = await withdraw(h.tokens.student1);
    assert.equal(done.status, 200);
    assert.equal(done.body.data.status, "CANCELLED");
    assert.equal(done.body.data.canReply, false);
    assert.equal((await withdraw(h.tokens.student1)).status, 409);
    assert.equal((await setStatus(t.bus2.id, { status: "RESOLVED", note: "x" }, h.tokens.teacher2)).status, 409);

    const close = await setStatus(t.payslip.id, { status: "CLOSED" }, h.tokens.helpdeskManager);
    assert.equal(close.status, 422);
    assert.match(close.body.message, /closed without being resolved/);
  });

  it("transfers a ticket to another category and its handlers", async () => {
    await request("PUT", `${HD}/tickets/${t.bus.id}/assignment`, {
      as: h.tokens.teacher2,
      body: { assigneeId: world.teacher2.userId }
    });
    const transfer = (categoryId, token = h.tokens.teacher2) =>
      request("POST", `${HD}/tickets/${t.bus.id}/transfer`, { as: token, body: { categoryId, note: "Not ours" } });
    assert.equal((await transfer(category("Transport").id)).status, 422);

    /* teacher2 handles Library too: stays the assignee */
    const toLibrary = await transfer(t.library.id);
    assert.equal(toLibrary.status, 200);
    assert.equal(toLibrary.body.data.category.name, "Library");
    assert.equal(toLibrary.body.data.assigneeId, world.teacher2.userId);

    const toFees = await transfer(category("Fees & payments").id);
    assert.equal(toFees.body.message, "Ticket moved to Fees & payments; its handlers are told");
    assert.equal(toFees.body.data.assigneeId, null);
    assert.ok(toFees.body.data.messages.some(m => m.isInternal && m.body === "Moved from Library: Not ours"));
    assert.equal((await request("GET", `${HD}/tickets/${t.bus.id}`, as(h.tokens.teacher2))).status, 404);
    assert.ok((await staffView(t.bus.id, h.tokens.office)).data.id);

    const own = (await ownView(t.bus.id, h.tokens.student1)).data;
    assert.deepEqual(
      own.timeline.filter(e => e.kind === "TRANSFERRED").map(e => [e.details.from, e.details.to]),
      [
        ["Transport", "Library"],
        ["Library", "Fees & payments"]
      ]
    );
    assert.ok(!own.messages.some(m => /Not ours/.test(m.body)));
    await settleJobs();
    assert.ok(
      (await inbox(h.tokens.office)).some(n => n.title === `Ticket ${t.bus.ticketNumber} moved to Fees & payments`)
    );
  });

  it("raises about a student from the staff side: a teacher only for the sections they teach", async () => {
    const students = (token, q) => get(`${MY}/students?q=${encodeURIComponent(q)}`, as(token));
    const forTeacher = (await students(h.tokens.teacher, "Fstudent")).data.map(x => x.id);
    assert.ok(forTeacher.includes(world.s1.id) && !forTeacher.includes(world.s3.id));
    const found = (await students(h.tokens.teacher, world.s1.admissionNumber)).data;
    assert.equal(found[0].id, world.s1.id);
    assert.match(found[0].section, /^.+-A$/);
    const forOffice = (await students(h.tokens.office, "Fstudent")).data.map(x => x.id);
    assert.ok(forOffice.includes(world.s1.id) && forOffice.includes(world.s3.id));
    /* Families have no picker */
    assert.equal((await request("GET", `${PORTAL}/students`, as(h.tokens.mother))).status, 404);

    const facilities = category("Facilities & maintenance").id;
    const ownSection = await raise(
      { categoryId: facilities, subject: "Broken bench in 1-A", studentId: world.s1.id },
      h.tokens.teacher,
      MY
    );
    assert.equal(ownSection.status, 201);
    assert.equal(ownSection.body.data.student.id, world.s1.id);
    const otherSection = await raise({ categoryId: facilities, studentId: world.s3.id }, h.tokens.teacher, MY);
    assert.equal(otherSection.status, 422);
    assert.match(otherSection.body.message, /sections you teach/);
    for (const token of [h.tokens.office, h.tokens.admin, h.tokens.helpdeskManager]) {
      const res = await raise({ categoryId: facilities, subject: "Lost ID card", studentId: world.s3.id }, token, MY);
      assert.equal(res.status, 201);
      assert.equal(res.body.data.student.id, world.s3.id);
    }
    const anonymous = await raise(
      { categoryId: category("Staff conduct").id, isAnonymous: true, studentId: world.s1.id },
      h.tokens.teacher,
      MY
    );
    assert.equal(anonymous.status, 422);
  });

  it("keeps FAQs: managers write them, everyone reads the published ones for them", async () => {
    const manager = h.tokens.helpdeskManager;
    const read = (token, query = "", base = PORTAL) => get(`${base}/faqs${query}`, as(token));
    /* The starting FAQs, filed under the default categories */
    const all = await get(`${HD}/faqs?limit=100`, as(manager));
    assert.equal(all.meta.total, 8);
    const receipt = all.data.find(f => f.question === "Where do I find a fee receipt?");
    assert.equal(receipt.category.name, "Fees & payments");
    assert.equal(receipt.isPublished, true);
    assert.deepEqual(receipt.votes, { helpful: 0, notHelpful: 0 });
    assert.equal(all.data.find(f => f.question === "What happens after I raise a ticket?").categoryId, null);

    /* Audiences: families don't see the staff FAQs and teachers not the families' */
    const mother = (await read(h.tokens.mother)).data.map(f => f.question);
    assert.ok(mother.includes("Where do I find a fee receipt?"));
    assert.ok(!mother.includes("Where do I find my payslips and leave balance?"));
    const teacher = (await read(h.tokens.teacher, "", MY)).data.map(f => f.question);
    assert.ok(teacher.includes("Where do I find my payslips and leave balance?"));
    assert.ok(!teacher.includes("Where do I find a fee receipt?"));
    assert.equal(
      (await read(h.tokens.student1)).data.some(f => f.question.startsWith("How do I tell the school")),
      false
    );
    assert.equal((await read(h.tokens.mother)).data[0].updater, undefined);

    /* Writing: managers and admins only */
    assert.equal((await request("GET", `${HD}/faqs`, as(h.tokens.teacher))).status, 403);
    assert.equal((await request("GET", `${HD}/faqs`, as(h.tokens.mother))).status, 403);
    const draft = await post(
      `${HD}/faqs`,
      {
        question: "When is the library open?",
        answer: "Monday to Friday, 8 am to 4 pm.\n\nOn Saturdays it closes at noon.",
        categoryId: t.library.id,
        audience: ["PARENT", "STUDENT"]
      },
      as(manager)
    );
    assert.equal(draft.message, "FAQ saved as a draft");
    assert.equal(draft.data.isPublished, false);
    assert.equal(draft.data.updater.firstName, "FhelpdeskManager");
    t.faq = draft.data;
    assert.equal(
      (
        await request("POST", `${HD}/faqs`, {
          as: manager,
          body: { ...draft.data, question: "when is the LIBRARY open?" }
        })
      ).status,
      409
    );
    assert.equal(
      (await request("POST", `${HD}/faqs`, { as: manager, body: { question: "x", answer: "y", audience: ["ALIENS"] } }))
        .status,
      400
    );
    /* Drafts are hidden from readers */
    assert.ok(!(await read(h.tokens.mother, "?q=library")).data.some(f => f.id === t.faq.id));
    assert.equal(
      (await request("PUT", `${PORTAL}/faqs/${t.faq.id}/vote`, { as: h.tokens.mother, body: { helpful: true } }))
        .status,
      404
    );
    const published = await patch(`${HD}/faqs/${t.faq.id}`, { isPublished: true }, as(h.tokens.admin));
    assert.ok(published.data.publishedAt);

    /* Search: any of the words, best match first; a category's FAQs come with the general ones */
    const search = (await read(h.tokens.mother, "?q=library%20opening%20hours")).data;
    assert.equal(search[0].id, t.faq.id);
    assert.equal(search[0].answer, "Monday to Friday, 8 am to 4 pm.\n\nOn Saturdays it closes at noon.");
    const suggested = (await read(h.tokens.mother, `?categoryId=${category("Fees & payments").id}&q=receipt`)).data;
    assert.equal(suggested[0].question, "Where do I find a fee receipt?");
    const inFees = (await read(h.tokens.mother, `?categoryId=${category("Fees & payments").id}`)).data;
    assert.ok(inFees.every(f => f.categoryId === category("Fees & payments").id || f.categoryId === null));
    assert.ok(inFees.some(f => f.categoryId === null));

    /* "Was this helpful?": one answer per person, which they can change */
    const vote = helpful =>
      request("PUT", `${PORTAL}/faqs/${t.faq.id}/vote`, { as: h.tokens.mother, body: { helpful } });
    assert.equal((await vote(true)).body.data.myVote, true);
    assert.equal((await vote(false)).body.data.myVote, false);
    await request("PUT", `${PORTAL}/faqs/${t.faq.id}/vote`, { as: h.tokens.student1, body: { helpful: true } });
    assert.equal((await read(h.tokens.mother, "?q=library")).data.find(f => f.id === t.faq.id).myVote, false);
    assert.deepEqual((await get(`${HD}/faqs/${t.faq.id}`, as(manager))).data.votes, { helpful: 1, notHelpful: 1 });
    /* Not for teachers: the FAQ is for families */
    assert.equal(
      (await request("PUT", `${MY}/faqs/${t.faq.id}/vote`, { as: h.tokens.teacher, body: { helpful: true } })).status,
      404
    );

    assert.equal((await request("DELETE", `${HD}/faqs/${t.faq.id}`, as(manager))).body.message, "FAQ removed");
    assert.ok(!(await read(h.tokens.mother, "?q=library")).data.some(f => f.id === t.faq.id));
  });

  it("keeps files with their ticket and reply; internal ones never reach the raiser", async () => {
    const own = await upload(`${PORTAL}/tickets/${t.bus.id}/attachments`, {
      token: h.tokens.student1,
      name: "ticket.pdf"
    });
    assert.equal(own.status, 201);
    assert.deepEqual(Object.keys(own.body.data).sort(), ["contentType", "createdAt", "fileName", "id", "size"]);
    const wrongType = await upload(`${PORTAL}/tickets/${t.bus.id}/attachments`, {
      token: h.tokens.student1,
      bytes: Buffer.from("MZ"),
      type: "application/x-msdownload",
      name: "virus.exe"
    });
    assert.equal(wrongType.status, 400);

    const note = await request("POST", `${HD}/tickets/${t.bus.id}/replies`, {
      as: h.tokens.office,
      body: { body: "Gate pass scan", internal: true }
    });
    const noteId = note.body.data.messages.find(m => m.body === "Gate pass scan").id;
    assert.equal((await upload(`${HD}/tickets/${t.bus.id}/attachments`, { token: h.tokens.office })).status, 422);
    const internalFile = await upload(`${HD}/tickets/${t.bus.id}/attachments`, {
      token: h.tokens.office,
      messageId: noteId,
      name: "gate-pass.pdf"
    });
    assert.equal(internalFile.status, 201);
    /* Only the author attaches to a reply */
    assert.equal(
      (await upload(`${HD}/tickets/${t.bus.id}/attachments`, { token: h.tokens.accountant, messageId: noteId })).status,
      404
    );

    const url = (base, fileId, token) =>
      request("GET", `${base}/tickets/${t.bus.id}/attachments/${fileId}/download-url`, as(token));
    assert.equal((await url(PORTAL, own.body.data.id, h.tokens.student1)).status, 200);
    assert.equal((await url(HD, own.body.data.id, h.tokens.office)).status, 200);
    assert.equal((await url(HD, internalFile.body.data.id, h.tokens.office)).status, 200);
    assert.equal((await url(PORTAL, internalFile.body.data.id, h.tokens.student1)).status, 404);
    assert.equal((await url(PORTAL, own.body.data.id, h.tokens.mother)).status, 404);

    const raiserSide = (await ownView(t.bus.id, h.tokens.student1)).data;
    assert.deepEqual(
      raiserSide.attachments.map(a => a.fileName),
      ["ticket.pdf"]
    );
    assert.ok(!JSON.stringify(raiserSide).includes("gate-pass.pdf"));
    const staffSide = (await staffView(t.bus.id, h.tokens.office)).data;
    assert.deepEqual(
      staffSide.messages.find(m => m.id === noteId).attachments.map(a => a.fileName),
      ["gate-pass.pdf"]
    );
  });

  it("reports volume and satisfaction to the helpdesk manager, without SLA figures", async () => {
    const report = await get(`${HD}/reports/summary`, as(h.tokens.helpdeskManager));
    const { open, volume, satisfaction, byCategory, byType, monthly } = report.data;
    const raised = Number((await h.pool.query("SELECT count(*) FROM helpdesk_tickets")).rows[0].count);
    assert.equal(volume.raised, raised);
    assert.ok(volume.anonymous >= 1);
    assert.equal(volume.withdrawn, 1);
    assert.ok(open.total >= 3 && open.unassigned >= 1);
    assert.equal(satisfaction.average, 5);
    assert.equal(satisfaction.ratings, 1);
    assert.equal(satisfaction.distribution.find(d => d.stars === 5).count, 1);
    /* SLA disabled (D-89) */
    assert.equal(report.data.times, undefined);
    assert.equal(open.overdue, undefined);
    assert.equal(byCategory[0].overdueNow, undefined);
    assert.equal(byCategory.find(c => c.name === "Fees & payments").averageRating, 5);
    assert.equal(byType.length, 5);
    assert.equal(monthly.length, 12);
    /* Date-independent: one ticket was moved 9 days back, which is last month on the 1st-9th */
    assert.equal(
      monthly.reduce((n, m) => n + m.raised, 0),
      raised
    );
    const tz = (await get("/api/v1/administration/settings")).data.timezone ?? "UTC";
    const thisMonth = Number(
      (
        await h.pool.query(
          `SELECT count(*) FROM helpdesk_tickets
           WHERE to_char(created_at AT TIME ZONE $1, 'YYYY-MM') = to_char(now() AT TIME ZONE $1, 'YYYY-MM')`,
          [tz]
        )
      ).rows[0].count
    );
    assert.equal(monthly.at(-1).raised, thisMonth);
    assertNoMother(report, "the report");
    assert.equal((await request("GET", `${HD}/reports/summary`, as(h.tokens.teacher))).status, 403);
    assert.equal(
      (await request("GET", `${HD}/reports/summary?from=2020-01-01&to=2026-12-31`, as(h.tokens.helpdeskManager)))
        .status,
      422
    );
  });

  it("removes only categories without tickets; a disabled one takes no new tickets", async () => {
    const used = await request("DELETE", `${HD}/categories/${category("Transport").id}`);
    assert.equal(used.status, 409);
    assert.match(used.body.message, /Disable it instead/);
    const temp = await post(`${HD}/categories`, { name: "Canteen", raiserGroups: ["STUDENT"] });
    assert.equal((await del(`${HD}/categories/${temp.data.id}`)).message, "Canteen removed");

    await patch(`${HD}/categories/${t.library.id}`, { isEnabled: false }, as(h.tokens.helpdeskManager));
    assert.ok(!(await get(`${PORTAL}/categories`, as(h.tokens.mother))).data.some(c => c.id === t.library.id));
    const closed = await raise({ categoryId: t.library.id });
    assert.equal(closed.status, 422);
    assert.match(closed.body.message, /not taking new tickets/);
    await patch(`${HD}/categories/${t.library.id}`, { isEnabled: true });
  });

  it("hands an anonymous ticket raised before follow-up tokens its token, and unlinks it when it comes back (AUD-141)", async () => {
    const res = await raise({
      categoryId: category("Staff conduct").id,
      type: "COMPLAINT",
      isAnonymous: true,
      subject: "Raised before the tokens",
      description: "As an older release stored it."
    });
    assert.equal(res.status, 201);
    const id = res.body.data.id;
    /* As stored before migration 0082: the raiser on the row, her reply and event with her id */
    await h.pool.query("UPDATE helpdesk_tickets SET raised_by = $2, reporter_token_hash = NULL WHERE id = $1", [
      id,
      t.motherUserId
    ]);
    await h.pool.query(
      `INSERT INTO helpdesk_ticket_messages (tenant_id, ticket_id, author_id, by_raiser, body)
       SELECT tenant_id, id, raised_by, true, 'An older reply' FROM helpdesk_tickets WHERE id = $1`,
      [id]
    );
    await h.pool.query("UPDATE helpdesk_ticket_events SET actor_id = $2 WHERE ticket_id = $1 AND by_raiser", [
      id,
      t.motherUserId
    ]);

    /* Her list hands over a token (each visit a new one, until one comes back) */
    const first = (await get(`${PORTAL}/tickets`, as(h.tokens.mother))).data.find(x => x.id === id);
    assert.match(first.reporterToken, /^[A-Za-z0-9_-]{43}$/);
    const again = (await get(`${PORTAL}/tickets`, as(h.tokens.mother))).data.find(x => x.id === id);
    assert.ok(again.reporterToken && again.reporterToken !== first.reporterToken);
    assert.equal((await ownView(id)).data.id, id, "still hers by raised_by until a token comes back");

    const headers = { "x-helpdesk-follow-up": [t.anon.reporterToken, again.reporterToken].join(",") };
    const held = (await get(`${PORTAL}/tickets`, { as: h.tokens.mother, headers })).data.find(x => x.id === id);
    assert.equal(held.reporterToken, undefined);
    const linked = await h.pool.query(
      `SELECT 'ticket' AS what FROM helpdesk_tickets WHERE id = $1 AND raised_by IS NOT NULL
       UNION ALL SELECT 'reply' FROM helpdesk_ticket_messages WHERE ticket_id = $1 AND author_id IS NOT NULL
       UNION ALL SELECT 'event' FROM helpdesk_ticket_events WHERE ticket_id = $1 AND by_raiser AND actor_id IS NOT NULL`,
      [id]
    );
    assert.deepEqual(linked.rows, []);
    assert.equal((await request("GET", `${PORTAL}/tickets/${id}`, as(h.tokens.mother))).status, 404);
    const detail = await get(`${PORTAL}/tickets/${id}`, { as: h.tokens.mother, headers });
    assert.deepEqual(
      detail.data.messages.map(m => [m.body, m.byRaiser]),
      [["An older reply", true]]
    );
    /* Another family holding nothing sees nothing */
    assert.equal((await request("GET", `${PORTAL}/tickets/${id}`, as(h.tokens.student1))).status, 404);
  });
});
