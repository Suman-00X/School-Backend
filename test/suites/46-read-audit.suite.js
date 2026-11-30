import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, call, get } from "../helpers/harness.js";

/* AUD-068 (AR-C2A-5): exports, generated downloads, document links and reads of sensitive
   details are in the audit trail (who, what, how many), never the data itself */

const AC = "/api/v1/administration/access";
const LOG = "/api/v1/administration/audit-logs";
const put = (url, body, options = {}, status = 200) => call("PUT", url, { ...options, body }, status);

/* The newest entry matching, written since `since` (just after the response; earlier suites
   exported too) */
const entryFor = async (filter, since) => {
  filter = { ...filter, createdAt: { $gte: since } };
  for (let i = 0; i < 100; i++) {
    const entry = await h.modules.AuditLog.findOne({ tenantId: h.tenant.id, ...filter })
      .sort({ createdAt: -1 })
      .lean();
    if (entry) return entry;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return assert.fail(`no audit entry for ${JSON.stringify(filter)}`);
};

const inYear = () => ({ "x-academic-year-id": world.exam.academicYearId });

describe("read audit: exports and downloads", () => {
  it("records a student register export with its filters and row count, not its rows", async () => {
    const since = new Date();
    const res = await request("GET", "/api/v1/reports/exports/students?format=csv", {
      as: h.tokens.office,
      headers: inYear()
    });
    assert.equal(res.status, 200);
    const rows = res.buffer.toString().trim().split("\r\n").length - 1;
    const entry = await entryFor({ access: "EXPORT", permission: "reports.exports.students" }, since);
    assert.equal(entry.userId, world.office.userId);
    assert.equal(entry.method, "GET");
    assert.equal(entry.payload.count, rows);
    assert.equal(entry.payload.query.format, "csv");
    assert.match(entry.summary, /^students-.*\.csv$/);
    assert.doesNotMatch(JSON.stringify(entry), /Fstudent|@test\.school/, "no names or emails in the entry");
  });

  it("records generated PDFs and government files", async () => {
    const since = new Date();
    const pdf = await request(
      "GET",
      `/api/v1/academics/report-cards/students/${world.s1.id}/pdf?examId=${world.exam.id}`,
      {
        headers: inYear()
      }
    );
    assert.equal(pdf.status, 200);
    const card = await entryFor({ access: "EXPORT", permission: "academics.reportCards.read" }, since);
    assert.match(card.summary, /\.pdf$/);

    /* The UDISE+ file needs the school's opt-in (already on after the NEP suite) */
    const optIn = await request("PATCH", "/api/v1/academics/nep-policy", {
      body: { udiseExport: true, udiseCode: "09123456789" }
    });
    assert.equal(optIn.status, 200, JSON.stringify(optIn.body));
    const udise = await request(
      "GET",
      `/api/v1/reports/government-exports/udise?format=csv&sectionId=${world.s1A.id}`,
      {
        as: h.tokens.office,
        headers: inYear()
      }
    );
    assert.equal(udise.status, 200, udise.buffer.toString().slice(0, 300));
    const gov = await entryFor({ access: "EXPORT", permission: "reports.governmentExports.read" }, since);
    assert.equal(gov.payload.query.sectionId, world.s1A.id);
    assert.equal(typeof gov.payload.count, "number");
  });

  it("lists recorded reads in the audit log viewer, by kind", async () => {
    const exports = await get(`${LOG}?access=EXPORT&limit=100`);
    assert.ok(exports.data.length >= 3, `${exports.data.length} export entries`);
    assert.ok(exports.data.every(e => e.access === "EXPORT"));
    const reads = await get(`${LOG}?access=ANY&limit=100`);
    assert.ok(
      reads.data.some(e => e.access === "SENSITIVE_READ") || reads.data.some(e => e.access === "DOWNLOAD_LINK")
    );
    assert.ok(reads.data.every(e => e.method === "GET"));
    assert.equal((await get(`${LOG}?method=GET&limit=1`)).meta.total, reads.meta.total);
  });
});

describe("read audit: exports follow what the role may read", () => {
  it("the register leaves out the columns a role may not read; government files need the sensitive details", async () => {
    /* The accountant is given the register through the role policy, without sensitive details */
    await put(`${AC}/role-policies/ACCOUNTANT`, { added: ["reports.exports.students"] });
    await put(`${AC}/role-policies/STAFF`, { removed: ["users.students.readSensitive"] });
    try {
      const csv = await request("GET", "/api/v1/reports/exports/students?format=csv", {
        as: h.tokens.accountant,
        headers: inYear()
      });
      assert.equal(csv.status, 200);
      const header = csv.buffer
        .toString()
        .replace(/^\uFEFF/, "")
        .split("\r\n")[0];
      assert.doesNotMatch(header, /Date of birth|Gender/);
      assert.match(header, /Email/);
      assert.match(header, /Parent phone/);

      const udise = await request("GET", `/api/v1/reports/government-exports/udise?format=csv`, {
        as: h.tokens.office,
        headers: inYear()
      });
      assert.equal(udise.status, 403);
      assert.match(udise.body.message, /sensitive details/);
    } finally {
      await put(`${AC}/role-policies/ACCOUNTANT`, { removed: [], added: [] });
      await put(`${AC}/role-policies/STAFF`, { removed: [], added: [] });
    }
  });
});
