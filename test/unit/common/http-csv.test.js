/* HTTP and file-format helpers: the success envelope (common/http/responses.js), If-Match
   versions (preconditions.js), error constructors (errors.js), CSV export with spreadsheet-
   injection guarding (export/exporters.js toCsv) and CSV import with header normalisation
   (import/csv.js), including Indian data (rupee headers, comma addresses, Hindi headers).

     node --test test/unit/common/http-csv.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toCsv } from "../../../src/common/export/exporters.js";
import {
  AppError,
  conflict,
  forbidden,
  invalidField,
  notFound,
  staleVersion
} from "../../../src/common/http/errors.js";
import { expectedVersion } from "../../../src/common/http/preconditions.js";
import { accepted, created, done, ok, okPage, paginated } from "../../../src/common/http/responses.js";
import { parseCsv, parseCsvTable } from "../../../src/common/import/csv.js";

const fakeRes = () => ({
  locals: {},
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  }
});
const csv = text => Buffer.from(text, "utf8");
const badRequestWith = pattern => error => error.status === 400 && pattern.test(error.message);

describe("responses (success envelope)", () => {
  it("ok: 200 with data, default message, and the entity id for the audit trail", () => {
    const res = fakeRes();
    ok(res, { id: "s1", name: "Aarav" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { success: true, message: "Request successful", data: { id: "s1", name: "Aarav" } });
    assert.equal(res.locals.entityId, "s1");
    assert.equal(res.locals.summary, "Request successful");
  });

  it("created: 201 with its own message", () => {
    const res = fakeRes();
    created(res, { id: "c1" }, "Class created");
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.message, "Class created");
    assert.equal(res.locals.entityId, "c1");
  });

  it("ok without data sends data: null and no entity id", () => {
    const res = fakeRes();
    ok(res);
    assert.deepEqual(res.body, { success: true, message: "Request successful", data: null });
    assert.equal("entityId" in res.locals, false);
  });

  it("paginated: rows as data, meta alongside", () => {
    const res = fakeRes();
    paginated(res, { rows: [{ id: 1 }], meta: { page: 1, limit: 20, total: 1, totalPages: 1 } });
    assert.deepEqual(res.body.data, [{ id: 1 }]);
    assert.deepEqual(res.body.meta, { page: 1, limit: 20, total: 1, totalPages: 1 });
  });

  it("okPage, done and accepted", () => {
    const page = fakeRes();
    okPage(page, { totalDue: "1250.00" }, { page: 2 });
    assert.deepEqual(page.body, {
      success: true,
      message: "Request successful",
      data: { totalDue: "1250.00" },
      meta: { page: 2 }
    });
    const finished = fakeRes();
    done(finished, "Student archived");
    assert.deepEqual(finished.body, { success: true, message: "Student archived", data: null });
    const later = fakeRes();
    accepted(later, { jobId: "j1" }, "Export started");
    assert.equal(later.statusCode, 202);
    assert.equal("meta" in later.body, false);
  });
});

describe("expectedVersion (If-Match)", () => {
  const req = header => ({ get: name => (name === "If-Match" ? header : undefined) });

  it("reads a quoted, weak or bare timestamp", () => {
    assert.equal(expectedVersion(req('"2026-11-30T09:15:02.123Z"')), "2026-11-30T09:15:02.123Z");
    assert.equal(expectedVersion(req('W/"2026-11-30T09:15:02.123Z"')), "2026-11-30T09:15:02.123Z");
    assert.equal(expectedVersion(req("  2026-11-30T09:15:02.123Z ")), "2026-11-30T09:15:02.123Z");
  });

  it("treats no header, '*' and empty quotes as 'any version'", () => {
    assert.equal(expectedVersion(req(undefined)), undefined);
    assert.equal(expectedVersion(req('"*"')), undefined);
    assert.equal(expectedVersion(req("*")), undefined);
    assert.equal(expectedVersion(req('""')), undefined);
    assert.equal(expectedVersion({}), undefined);
  });

  it("refuses something that is not a date with 400", () => {
    assert.throws(() => expectedVersion(req('"abc123"')), badRequestWith(/If-Match must be the record's updatedAt/));
  });

  it("passes anything Date.parse accepts, not only ISO timestamps", () => {
    /* Loose by design (Date.parse): an RFC 2822 date gets through and is compared as text later */
    assert.equal(expectedVersion(req('"30 Nov 2026"')), "30 Nov 2026");
  });
});

describe("errors", () => {
  it("carries status, code and message", () => {
    const error = notFound("Student");
    assert.ok(error instanceof AppError && error instanceof Error);
    assert.deepEqual([error.status, error.code, error.message], [404, "NOT_FOUND", "Student not found"]);
    assert.deepEqual([forbidden().status, forbidden().code], [403, "FORBIDDEN"]);
    assert.equal(conflict("Roll number taken").status, 409);
  });

  it("staleVersion carries the current record for the client to show", () => {
    const current = { id: "s1", updatedAt: "2026-11-30T09:15:02.123Z" };
    const error = staleVersion(current);
    assert.deepEqual([error.status, error.code], [409, "VERSION_CONFLICT"]);
    assert.deepEqual(error.details, [{ field: "version", message: "is not the record's current version", current }]);
  });

  it("staleVersion of a deleted record reports current: null", () => {
    assert.equal(staleVersion(undefined).details[0].current, null);
  });

  it("invalidField: a 422 business-rule failure reported on its field, for forms", () => {
    const error = invalidField("dueDate", "must be on or before 2027-03-31, when 2026-27 ends");
    assert.deepEqual([error.status, error.code], [422, "VALIDATION_ERROR"]);
    assert.equal(error.message, "dueDate must be on or before 2027-03-31, when 2026-27 ends");
    assert.deepEqual(error.details, [
      { location: "body", field: "dueDate", message: "must be on or before 2027-03-31, when 2026-27 ends" }
    ]);
  });
});

describe("toCsv", () => {
  const columns = keys => keys.map(key => ({ key, header: key }));

  it("starts with a UTF-8 BOM (Excel shows ₹ and Indian scripts correctly) and ends lines with CRLF", () => {
    const out = toCsv(
      [{ a: "राम", b: "₹1,250" }],
      [
        { key: "a", header: "Name" },
        { key: "b", header: "Amount (₹)" }
      ]
    );
    assert.equal(out, '﻿Name,Amount (₹)\r\nराम,"₹1,250"\r\n');
  });

  it("quotes commas, quotes and newlines (RFC 4180)", () => {
    const out = toCsv([{ address: "12, MG Road\nBengaluru", note: 'say "hi"' }], columns(["address", "note"]));
    assert.equal(out, '﻿address,note\r\n"12, MG Road\nBengaluru","say ""hi"""\r\n');
  });

  it("prefixes formula-like cells with ' against spreadsheet injection, headers too", () => {
    const out = toCsv(
      [{ a: '=HYPERLINK("x")', b: "@SUM(A1)", c: "\tx" }],
      [
        { key: "a", header: "=evil" },
        { key: "b", header: "b" },
        { key: "c", header: "c" }
      ]
    );
    assert.equal(out, '﻿\'=evil,b,c\r\n"\'=HYPERLINK(""x"")",\'@SUM(A1),\'\tx\r\n');
  });

  it("keeps plain negative numbers as numbers, but still prefixes +91 phone numbers", () => {
    /* -500 (a refund, an adjustment) stays a number in the spreadsheet; +91 98765 43210 opens as text */
    const out = toCsv(
      [{ amount: -500, text: "-12.50", phone: "+91 98765 43210" }],
      columns(["amount", "text", "phone"])
    );
    assert.equal(out, "﻿amount,text,phone\r\n-500,-12.50,'+91 98765 43210\r\n");
  });

  it("still prefixes a cell that starts with - but is not a plain number", () => {
    const out = toCsv([{ a: "-1+1", b: "-A1", c: "-5,000", d: "- 5" }], columns(["a", "b", "c", "d"]));
    assert.equal(out, "﻿a,b,c,d\r\n'-1+1,'-A1,\"'-5,000\",'- 5\r\n");
  });

  it("writes null and undefined as empty, keeps 0, and takes computed columns", () => {
    const out = toCsv(
      [{ first: "Asha", last: "Rao", fee: 0, gone: null }],
      [
        { header: "Name", value: row => `${row.first} ${row.last}` },
        { key: "fee", header: "Fee" },
        { key: "gone", header: "Gone" },
        { key: "missing", header: "Missing" }
      ]
    );
    assert.equal(out, "﻿Name,Fee,Gone,Missing\r\nAsha Rao,0,,\r\n");
  });

  it("writes only the header for no rows", () => {
    assert.equal(toCsv([], columns(["a", "b"])), "﻿a,b\r\n");
  });
});

describe("parseCsv (rows as objects)", () => {
  it("strips the BOM, trims cells, camel-cases headers and turns empty cells into undefined", () => {
    const rows = parseCsv(
      csv("﻿First Name,Last Name,Date of Birth,Roll No.,  e-mail  \n Aarav , Sharma ,2015-04-01,7,\n\n")
    );
    assert.deepEqual(rows, [
      { firstName: "Aarav", lastName: "Sharma", dateOfBirth: "2015-04-01", rollNo: "7", eMail: undefined }
    ]);
  });

  it("reads quoted commas and line breaks inside a cell (Indian addresses)", () => {
    assert.deepEqual(parseCsv(csv('name,address\n"Rao, K.","12, MG Road\nBengaluru"\n')), [
      { name: "Rao, K.", address: "12, MG Road\nBengaluru" }
    ]);
  });

  it("tolerates rows with fewer or more cells than the header", () => {
    assert.deepEqual(parseCsv(csv("a,b\n1,2,3\n4\n")), [{ a: "1", b: "2" }, { a: "4" }]);
  });

  it("splits a header at apostrophes: Father's Name -> fatherSName", () => {
    assert.deepEqual(parseCsv(csv("Father's Name\nRakesh\n")), [{ fatherSName: "Rakesh" }]);
  });

  it("keeps Hindi (and other non-Latin) headers as keys, each its own", () => {
    assert.deepEqual(parseCsv(csv("नाम,Class\nराम,5\n")), [{ नाम: "राम", class: "5" }]);
    assert.deepEqual(parseCsv(csv("पिता का नाम,माता का नाम\nरमेश,सीता\n")), [{ पिताकानाम: "रमेश", माताकानाम: "सीता" }]);
    assert.deepEqual(parseCsv(csv("Café Name\nx\n")), [{ caféName: "x" }]);
  });

  it("refuses a file with no data rows, an unclosed quote, or too many rows (400)", () => {
    assert.throws(() => parseCsv(csv("a,b\n")), badRequestWith(/no data rows/));
    assert.throws(() => parseCsv(csv('a,b\n"unterminated,2\n')), badRequestWith(/could not be read/));
    assert.throws(() => parseCsv(csv("a\n1\n2\n3\n"), { maxRows: 2 }), badRequestWith(/has 3 rows; the limit is 2/));
  });
});

describe("parseCsvTable (header row + cell arrays)", () => {
  it("keeps headers as written (trimmed) and empty cells as undefined", () => {
    assert.deepEqual(parseCsvTable(csv("﻿ First Name ,Class\nAarav,,\n")), {
      headers: ["First Name", "Class"],
      rows: [["Aarav", undefined, undefined]]
    });
  });

  it("refuses a blank header row, no data rows and too many rows", () => {
    assert.throws(() => parseCsvTable(csv(",,\n1,2\n")), badRequestWith(/no header row/));
    assert.throws(() => parseCsvTable(csv("")), badRequestWith(/no header row/));
    assert.throws(() => parseCsvTable(csv("a,b\n")), badRequestWith(/no data rows/));
    assert.throws(() => parseCsvTable(csv("a\n1\n2\n3\n"), { maxRows: 2 }), badRequestWith(/limit is 2/));
  });
});
