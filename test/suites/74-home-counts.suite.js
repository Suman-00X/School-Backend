import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, get } from "../helpers/harness.js";

/* GET /me/home-counts (AUD-155): the home cards' counts in one read. Each count must be the
   total the card's own list gives the same person (same filters and scope), and present only
   when that person holds the list's permission and the card's. */

const API = "/api/v1";
const ACCESS = `${API}/administration/access/me/access`;
const keysOf = access => access.modules.flatMap(m => m.resources.flatMap(r => r.permissions.map(p => p.key)));

/* key -> the list it counts and the permissions it needs */
const CARDS = today => ({
  classes: { list: "/academics/classes", permissions: ["academics.classes.read"] },
  sections: { list: "/academics/sections", permissions: ["academics.sections.read"] },
  students: { list: "/users/students", permissions: ["users.students.read"] },
  teachers: { list: "/users/teachers", permissions: ["users.teachers.read"] },
  staff: { list: "/users/staff", permissions: ["users.staff.read"] },
  subjects: { list: "/academics/subjects", permissions: ["academics.subjects.read"] },
  gradeScales: { list: "/academics/grade-scales", permissions: ["academics.gradeScales.read"] },
  feeStructures: { list: "/finance/fee-structures", permissions: ["finance.feeStructures.read"] },
  overdueInvoices: { list: "/finance/invoices?overdue=true", permissions: ["finance.invoices.read"] },
  paymentsToday: { list: `/finance/payments?from=${today}&to=${today}`, permissions: ["finance.payments.read"] },
  overdueLoans: { list: "/library/loans?overdue=true", permissions: ["library.loans.read"] },
  pendingLeave: {
    list: "/hr/leave-requests?status=PENDING",
    permissions: ["hr.leaveRequests.read", "hr.leaveRequests.decide"]
  },
  lowStock: { list: "/inventory/items?lowStock=true", permissions: ["inventory.items.read"] },
  unassignedTickets: { list: "/helpdesk/tickets?view=UNASSIGNED", permissions: ["helpdesk.tickets.handle"] }
});

const withLimit = url => `${API}${url}${url.includes("?") ? "&" : "?"}limit=1`;

describe("home page counts (AUD-155)", () => {
  for (const who of [
    "admin",
    "principal",
    "accountant",
    "teacher",
    "office",
    "librarian",
    "hrManager",
    "inventoryManager",
    "helpdeskManager",
    "mother",
    "student1"
  ]) {
    it(`gives ${who} the totals of the lists they may read, and only those`, async () => {
      const as = h.tokens[who];
      assert.ok(as, `${who} has a token`);
      const { data } = await get(`${API}/me/home-counts`, { as });
      const held = new Set(keysOf((await get(ACCESS, { as })).data));
      const expected = {};
      for (const [key, card] of Object.entries(CARDS(data.today))) {
        if (!card.permissions.every(p => held.has(p))) continue;
        expected[key] = (await get(withLimit(card.list), { as })).meta.total;
      }
      assert.deepEqual(data.counts, expected);
    });
  }

  it("counts the year-bound lists in the year asked for", async () => {
    const years = (await get(`${API}/academics/academic-years?limit=100`)).data;
    const other = years.find(y => !y.isCurrent);
    assert.ok(other, "the school has a year besides the current one");
    const headers = { "X-Academic-Year-Id": other.id };
    const { data } = await get(`${API}/me/home-counts`, { headers });
    assert.equal(data.academicYearId, other.id);
    assert.equal(data.counts.sections, (await get(withLimit("/academics/sections"), { headers })).meta.total);
    assert.equal(data.counts.feeStructures, (await get(withLimit("/finance/fee-structures"), { headers })).meta.total);
    assert.equal(
      data.counts.overdueInvoices,
      (await get(withLimit("/finance/invoices?overdue=true"), { headers })).meta.total
    );

    const bad = await get(`${API}/me/home-counts`, { headers: { "X-Academic-Year-Id": "nope" } }, 400);
    assert.match(bad.message, /X-Academic-Year-Id/);
  });
});
