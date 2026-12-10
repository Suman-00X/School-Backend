/* The shared validators (common/validation/schemas.js) and the readable error messages
   (zod.js): ids, trimmed and collapsed text, codes, emails, phones, calendar dates (leap
   days, DD-MM-YYYY refused), coerced numbers from query strings, pagination and sort
   parameters, PATCH and bulk bodies, optimistic-concurrency versions and dates of birth
   (the clock is mocked for "not in the future").

     node --test test/unit/common/validation.test.js */
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  birthDate,
  bulkBody,
  code,
  date,
  email,
  id,
  idParams,
  listQuery,
  name,
  nonNegativeInt,
  optionalText,
  paginationQuery,
  patchBody,
  phone,
  positiveInt,
  searchParam,
  sortParam,
  text,
  version
} from "../../../src/common/validation/schemas.js";
import { z } from "../../../src/common/validation/zod.js";

/* -> the parsed value, or throws */
const ok = (schema, value) => {
  const result = schema.safeParse(value);
  assert.ok(result.success, `expected ${JSON.stringify(value)} to pass: ${result.error?.issues?.[0]?.message}`);
  return result.data;
};
/* -> ["path: message", ...] */
const errors = (schema, value) => {
  const result = schema.safeParse(value);
  assert.ok(!result.success, `expected ${JSON.stringify(value)} to fail`);
  return result.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`);
};
const error = (schema, value) => errors(schema, value)[0];

const UUID = "7d0e5f3c-3b1a-4c2e-9f4d-2a6b8c1d0e9f";

describe("id (uuid)", () => {
  it("accepts RFC 4122 ids in either case, and the nil and max ids", () => {
    ok(id(), UUID);
    ok(id(), UUID.toUpperCase());
    ok(id(), "00000000-0000-0000-0000-000000000000");
    ok(id(), "ffffffff-ffff-ffff-ffff-ffffffffffff");
  });

  it("refuses a version 0 nibble, a bad variant, braces and non-strings", () => {
    assert.equal(error(id(), "7d0e5f3c-3b1a-0c2e-9f4d-2a6b8c1d0e9f"), ": must be a valid id");
    assert.equal(error(id(), "7d0e5f3c-3b1a-4c2e-1f4d-2a6b8c1d0e9f"), ": must be a valid id");
    assert.equal(error(id(), `{${UUID}}`), ": must be a valid id");
    assert.equal(error(id(), 5), ": must be a string");
    assert.equal(error(id(), undefined), ": is required");
  });

  it("idParams checks each named path parameter", () => {
    assert.deepEqual(errors(idParams("classId", "sectionId"), { classId: UUID, sectionId: "x" }), [
      "sectionId: must be a valid id"
    ]);
    assert.deepEqual(ok(idParams("classId"), { classId: UUID }), { classId: UUID });
  });
});

describe("text / optionalText / name / searchParam", () => {
  it("text trims, refuses blank, and checks the length after trimming", () => {
    assert.equal(ok(text(3), "  abc  "), "abc");
    assert.equal(error(text(), "   "), ": must not be empty");
    assert.equal(error(text(3), "abcd"), ": must be at most 3 characters");
    assert.equal(error(text(), 5), ": must be a string");
  });

  it("optionalText: null clears, a blank is stored as null, undefined leaves it (AUD-133)", () => {
    assert.equal(ok(optionalText(5), "   "), null);
    assert.equal(ok(optionalText(5), ""), null);
    assert.equal(ok(optionalText(5), null), null);
    assert.equal(ok(optionalText(5), undefined), undefined);
    assert.equal(ok(optionalText(5), "  ab "), "ab");
    assert.equal(error(optionalText(3), "abcd"), ": must be at most 3 characters");
    assert.equal(error(optionalText(), 5), ": must be a string");
  });

  it("name collapses runs of whitespace, tabs and no-break spaces to one space", () => {
    assert.equal(ok(name(), "  Class \t  1   A "), "Class 1 A");
    assert.equal(ok(name(), "Boys Hostel"), "Boys Hostel");
  });

  it("name checks its maximum after collapsing", () => {
    assert.equal(ok(name(7), "Class      1  "), "Class 1");
    assert.equal(error(name(), " \t "), ": must not be empty");
  });

  it("searchParam trims, then limits the length", () => {
    assert.equal(ok(searchParam(6), "  Sharma "), "Sharma");
    assert.equal(error(searchParam(5), "  abcdef "), ": must be at most 5 characters");
    assert.equal(ok(searchParam(), undefined), undefined);
  });
});

describe("code", () => {
  it("trims and upper-cases before checking", () => {
    assert.equal(ok(code(), " ma-01 "), "MA-01");
    assert.equal(ok(code(), "rt_01"), "RT_01");
  });

  it("refuses one character, a leading dash, more than 20 characters and inner spaces", () => {
    const message = ": must be 2-20 letters, digits, - or _, starting with a letter or digit";
    for (const bad of ["A", "-AB", "A".repeat(21), "RT 01"]) assert.equal(error(code(), bad), message);
    ok(code(), "A".repeat(20));
  });

  it("takes a pattern and message of its own", () => {
    const pin = code(/^[1-9]\d{5}$/, "must be a 6-digit PIN code");
    assert.equal(ok(pin, " 560001 "), "560001");
    assert.equal(error(pin, "060001"), ": must be a 6-digit PIN code");
  });
});

describe("email", () => {
  it("trims and lower-cases (sign-in emails compare case-insensitively)", () => {
    assert.equal(ok(email(), "  Principal@School.EDU.IN "), "principal@school.edu.in");
  });

  it("accepts plus addressing (one parent mailbox, several children)", () => {
    assert.equal(ok(email(), "parent+child1@gmail.com"), "parent+child1@gmail.com");
  });

  it("refuses no domain dot, spaces, double dots, empty and non-ASCII local parts", () => {
    for (const bad of ["a@b", "a b@c.in", "a..b@c.in", "", "राम@school.in"])
      assert.equal(error(email(), bad), ": must be a valid email");
  });
});

describe("phone (loose shape; indianMobile decides what is a mobile)", () => {
  it("trims and keeps the number as typed", () => {
    assert.equal(ok(phone(), " +91 98765-43210 "), "+91 98765-43210");
    assert.equal(ok(phone(), "(080) 2345 6789"), "(080) 2345 6789");
  });

  it("accepts 5-20 characters of digits, +, spaces, brackets and dashes", () => {
    ok(phone(), "12345");
    assert.equal(error(phone(), "1234"), ": must be a valid phone number");
    assert.equal(error(phone(), "+91 98765 43210 12345"), ": must be a valid phone number");
  });

  it("refuses letters, slashes and dots", () => {
    for (const bad of ["98765abcde", "98765/43210", "98765.43210"])
      assert.equal(error(phone(), bad), ": must be a valid phone number");
  });
});

describe("date (YYYY-MM-DD)", () => {
  it("accepts real calendar dates, including 29 February in a leap year", () => {
    ok(date(), "2026-04-01");
    ok(date(), "2028-02-29");
  });

  it("refuses impossible dates, Indian DD-MM-YYYY, missing zero padding and datetimes", () => {
    for (const bad of ["2026-02-29", "2026-04-31", "2026-13-01", "01-06-2026", "2026-6-1", "2026-06-01T00:00:00Z"])
      assert.equal(error(date(), bad), ": must be a valid date (YYYY-MM-DD)");
  });
});

describe("positiveInt / nonNegativeInt (coerced from query strings)", () => {
  it("coerces numeric strings, including exponent notation", () => {
    assert.equal(ok(positiveInt(), "5"), 5);
    assert.equal(ok(positiveInt(), "1e3"), 1000);
  });

  it("refuses zero, fractions and words for positiveInt", () => {
    assert.equal(error(positiveInt(), "0"), ": must be greater than 0");
    assert.equal(error(positiveInt(), ""), ": must be greater than 0");
    assert.equal(error(positiveInt(), "abc"), ": must be a number");
    /* the message reads "a int" (zod's expected type name), kept as it is */
    assert.equal(error(positiveInt(), "1.5"), ": must be a int");
  });

  it("nonNegativeInt reads an empty or blank value, or null, as 0 (Number coercion)", () => {
    /* Current behaviour: "?minDays=" becomes 0 rather than "not given" */
    assert.equal(ok(nonNegativeInt(), ""), 0);
    assert.equal(ok(nonNegativeInt(), "  "), 0);
    assert.equal(ok(nonNegativeInt(), null), 0);
    assert.equal(error(nonNegativeInt(), "-1"), ": must be at least 0");
  });
});

describe("paginationQuery / sortParam / listQuery", () => {
  it("defaults to page 1 of 20 and drops unknown parameters", () => {
    assert.deepEqual(ok(paginationQuery, {}), { page: 1, limit: 20 });
    assert.deepEqual(ok(paginationQuery, { page: "2", limit: "100", foo: "x" }), { page: 2, limit: 100 });
  });

  it("reports page and limit problems together", () => {
    assert.deepEqual(errors(paginationQuery, { page: "0", limit: "101" }), [
      "page: must be at least 1",
      "limit: must be at most 100"
    ]);
  });

  it("sortParam accepts a listed field with an optional direction", () => {
    const sort = sortParam(["name", "createdAt"]);
    assert.equal(ok(sort, "name:desc"), "name:desc");
    assert.equal(ok(sort, " createdAt "), "createdAt");
    assert.equal(ok(sort, undefined), undefined);
  });

  it("sortParam refuses unknown fields and directions instead of ignoring them", () => {
    const sort = sortParam(["name", "createdAt"]);
    assert.equal(error(sort, "email"), ": can sort by name, createdAt");
    assert.equal(error(sort, "name:up"), ": must be a field name, optionally followed by :asc or :desc");
    assert.ok(errors(sort, "name;drop table").includes(": must be a field name, optionally followed by :asc or :desc"));
  });

  it("listQuery adds filters, and ?sort= only when sort fields are given", () => {
    const withSort = listQuery({ status: z.enum(["ACTIVE", "INACTIVE"]).optional() }, { sort: ["name"] });
    assert.deepEqual(ok(withSort, { status: "ACTIVE", sort: "name:asc", limit: "5" }), {
      page: 1,
      limit: 5,
      status: "ACTIVE",
      sort: "name:asc"
    });
    assert.equal(error(withSort, { status: "GONE" }), "status: must be one of: ACTIVE, INACTIVE");
    assert.deepEqual(ok(listQuery({}, {}), { sort: "name" }), { page: 1, limit: 20 });
  });
});

describe("patchBody", () => {
  const schema = patchBody(z.object({ name: text(), code: code() }));

  it("makes every field optional", () => {
    assert.deepEqual(ok(schema, { name: "Section B" }), { name: "Section B" });
  });

  it("refuses an empty body, and one with only unknown fields (they are stripped first)", () => {
    assert.equal(error(schema, {}), ": must include at least one field to update");
    assert.equal(error(schema, { foo: 1 }), ": must include at least one field to update");
  });

  it("still validates the fields that are sent", () => {
    assert.equal(error(schema, { name: "  " }), "name: must not be empty");
  });
});

describe("bulkBody", () => {
  const section = z.object({ classId: z.string(), sectionName: text(), roll: z.number().optional() });
  const schema = bulkBody("sections", section, {
    max: 3,
    unique: [
      { field: "sectionName", key: s => `${s.classId}|${s.sectionName.toUpperCase()}` },
      { field: "roll", key: s => s.roll }
    ]
  });

  it("reports a repeat on the later item's field, pointing at the first", () => {
    const body = { sections: ["A", "B", "a"].map(sectionName => ({ classId: "c1", sectionName })) };
    assert.deepEqual(errors(schema, body), ["sections.2.sectionName: repeats sections.0 in this request"]);
  });

  it("checks each unique rule on its own, and skips items without a key", () => {
    const body = {
      sections: [
        { classId: "c1", sectionName: "A", roll: 1 },
        { classId: "c2", sectionName: "A", roll: 1 },
        { classId: "c3", sectionName: "A" }
      ]
    };
    assert.deepEqual(errors(schema, body), ["sections.1.roll: repeats sections.0 in this request"]);
  });

  it("needs one to max items", () => {
    assert.equal(error(schema, { sections: [] }), "sections: must contain at least 1 item");
    const four = [1, 2, 3, 4].map(i => ({ classId: `c${i}`, sectionName: "A" }));
    assert.equal(error(schema, { sections: four }), "sections: must contain at most 3 items");
    assert.equal(error(schema, {}), "sections: is required");
  });
});

describe("version (optimistic concurrency)", () => {
  it("accepts an ISO timestamp in UTC or with an IST offset, and null", () => {
    ok(version(), "2026-11-30T09:15:02.123Z");
    ok(version(), "2026-11-30T14:45:02+05:30");
    assert.equal(ok(version(), null), null);
    assert.equal(ok(version(), undefined), undefined);
  });

  it("refuses a bare date and a timestamp without an offset", () => {
    assert.equal(error(version(), "2026-11-30"), ": must be a valid datetime");
    assert.equal(error(version(), "2026-11-30T09:15:02"), ": must be a valid datetime");
  });
});

describe("birthDate (clock mocked)", () => {
  afterEach(() => mock.timers.reset());

  it("starts at 1900-01-01", () => {
    ok(birthDate(), "1900-01-01");
    assert.equal(error(birthDate(), "1899-12-31"), ": must be on or after 1900-01-01");
  });

  it("allows 'today' anywhere on Earth (UTC+14), so an IST date past UTC midnight is not future", () => {
    /* 20:00 UTC on 1 June is 01:30 IST on 2 June: a baby born 'today' in India */
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-01T20:00:00Z") });
    ok(birthDate(), "2026-06-02");
    assert.equal(error(birthDate(), "2026-06-03"), ": cannot be in the future");
  });

  it("refuses an impossible date before the range checks", () => {
    assert.equal(error(birthDate(), "2010-02-29"), ": must be a valid date (YYYY-MM-DD)");
  });

  it("gives a date in another format only the valid-date message, not 'in the future' too", () => {
    assert.deepEqual(errors(birthDate(), "31/02/2015"), [": must be a valid date (YYYY-MM-DD)"]);
    assert.deepEqual(errors(birthDate(), "12/05/2013"), [": must be a valid date (YYYY-MM-DD)"]);
  });
});

describe("zod messages (zod.js customError)", () => {
  it("says 'is required' for undefined and null, 'must be a <type>' otherwise", () => {
    assert.equal(error(z.string(), undefined), ": is required");
    assert.equal(error(z.string(), null), ": is required");
    assert.equal(error(z.number(), true), ": must be a number");
  });

  it("describes string, array and number bounds, inclusive or not", () => {
    assert.equal(error(z.string().min(3), "ab"), ": must be at least 3 characters");
    assert.equal(error(z.array(z.string()).min(2), ["a"]), ": must contain at least 2 items");
    assert.equal(error(z.array(z.string()).max(1), ["a", "b"]), ": must contain at most 1 item");
    assert.equal(error(z.number().min(1), 0), ": must be at least 1");
    assert.equal(error(z.number().positive(), 0), ": must be greater than 0");
    assert.equal(error(z.number().max(5), 6), ": must be at most 5");
    assert.equal(error(z.number().lt(5), 5), ": must be less than 5");
  });

  it("lists enum values and names unmatched unions", () => {
    assert.equal(
      error(z.enum(["FATHER", "MOTHER", "GUARDIAN"]), "UNCLE"),
      ": must be one of: FATHER, MOTHER, GUARDIAN"
    );
    const shape = z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]);
    assert.equal(error(shape, { c: 1 }), ": does not match any accepted shape");
  });

  it("names the format for other string formats", () => {
    assert.equal(error(z.url(), "nope"), ": must be a valid url");
    /* a .regex() without its own message reads "must be a valid regex": every validator in
       src passes a message, so this generic one should never reach a user */
    assert.equal(error(z.string().regex(/^a$/), "b"), ": must be a valid regex");
  });

  it("keeps zod's own text for custom refinements without a message", () => {
    assert.equal(
      error(
        z.string().refine(() => false),
        "x"
      ),
      ": Invalid input"
    );
  });
});
