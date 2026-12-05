import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { get, h, request } from "../helpers/harness.js";

/* ?sort=field[:asc|desc] on the main staff lists (AUD-108): allowlisted fields, empty values
   last, the row id as the final tie-breaker (pages never repeat or skip a row), unknown fields
   refused; `search` as the one name of the free-text filter (`q` kept as an alias). */

const U = "/api/v1/users";
const collate = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const lower = value => (value ?? "").toLowerCase();
const nameOf = row => lower(`${row.user.firstName} ${row.user.lastName}`);
const studentNameOf = row => lower(`${row.student.user.firstName} ${row.student.user.lastName}`);

/* Text in the database's own collation (an en_US database puts "émile" among the e's, a C one
   after "z"): JS decides when it agrees, else the database is asked */
const textOrdered = async (a, b, dir) => {
  const cmp = collate(a, b);
  if (dir === "asc" ? cmp <= 0 : cmp >= 0) return true;
  const { rows } = await h.pool.query(`SELECT $1::text ${dir === "asc" ? "<=" : ">="} $2::text AS ok`, [a, b]);
  return rows[0].ok;
};

/* Asserts rows come in `key` order (ascending, or descending with dir "desc"), empty values last */
const assertOrdered = async (rows, key, dir = "asc", label = "") => {
  assert.ok(rows.length > 1, `${label}: need at least two rows to check an order`);
  for (let i = 1; i < rows.length; i++) {
    const [a, b] = [key(rows[i - 1]), key(rows[i])];
    if (b === null || b === undefined) continue;
    assert.ok(a !== null && a !== undefined, `${label}: an empty value came before a filled one at ${i}`);
    const ok = typeof a === "number" ? (dir === "asc" ? a - b <= 0 : a - b >= 0) : await textOrdered(a, b, dir);
    assert.ok(ok, `${label}: ${JSON.stringify(a)} before ${JSON.stringify(b)} (${dir})`);
  }
};
const list = async (path, query) => (await get(`${path}${path.includes("?") ? "&" : "?"}limit=100&${query}`)).data;

describe("List sorting", () => {
  it("sorts the people lists by name, both ways, and by their other fields", async () => {
    for (const [path, extra] of [
      [`${U}/students`, ["admissionNumber", r => lower(r.admissionNumber)]],
      [`${U}/parents`, ["parentCode", r => lower(r.parentCode)]],
      [`${U}/staff`, ["employeeCode", r => lower(r.employeeCode)]],
      [`${U}/teachers`, ["employeeCode", r => lower(r.employeeCode)]]
    ]) {
      await assertOrdered(await list(path, "sort=name"), nameOf, "asc", `${path} name`);
      await assertOrdered(await list(path, "sort=name:desc"), nameOf, "desc", `${path} name:desc`);
      await assertOrdered(await list(path, `sort=${extra[0]}:desc`), extra[1], "desc", `${path} ${extra[0]}`);
    }
    await assertOrdered(await list(U, "sort=email"), r => lower(r.email), "asc", "accounts email");
    await assertOrdered(
      await list(`${U}/teachers`, "sort=joiningDate"),
      r => r.joiningDate,
      "asc",
      "teachers joiningDate"
    );
  });

  it("sorts invoices, payments, books and stock items by their columns", async () => {
    const invoices = await list("/api/v1/finance/invoices", "sort=balance:desc");
    await assertOrdered(invoices, r => Number(r.balance), "desc", "invoices balance");
    await assertOrdered(
      await list("/api/v1/finance/invoices", "sort=dueDate"),
      r => r.dueDate,
      "asc",
      "invoices dueDate"
    );
    await assertOrdered(
      await list("/api/v1/finance/invoices", "sort=student"),
      studentNameOf,
      "asc",
      "invoices student"
    );
    await assertOrdered(
      await list("/api/v1/finance/payments", "sort=amount"),
      r => Number(r.amount),
      "asc",
      "payments amount"
    );
    await assertOrdered(
      await list("/api/v1/library/books", "sort=title:desc"),
      r => lower(r.title),
      "desc",
      "books title"
    );
    await assertOrdered(
      await list("/api/v1/library/books", "sort=author"),
      r => lower(r.authors[0] ?? null) || null,
      "asc",
      "books author"
    );
    await assertOrdered(
      await list("/api/v1/inventory/items", "sort=stockOnHand:desc"),
      r => Number(r.stockOnHand),
      "desc",
      "items stock"
    );
    await assertOrdered(await list("/api/v1/inventory/items", "sort=sku"), r => lower(r.sku), "asc", "items sku");
  });

  it("pages through ties without repeating or skipping a row (the id breaks ties)", async () => {
    /* Many students share an admission date: walk the whole list two at a time */
    const all = await list(`${U}/students`, "sort=admissionDate");
    const seen = [];
    for (let page = 1; ; page++) {
      const body = await get(`${U}/students?sort=admissionDate&limit=2&page=${page}`);
      seen.push(...body.data.map(r => r.id));
      if (page >= body.meta.totalPages) break;
    }
    assert.equal(new Set(seen).size, seen.length, "a row came twice");
    assert.deepEqual(
      seen,
      all.map(r => r.id)
    );
    /* The default order is stable too */
    const first = (await get(`${U}/students?limit=100`)).data.map(r => r.id);
    const again = (await get(`${U}/students?limit=100`)).data.map(r => r.id);
    assert.deepEqual(again, first);
  });

  it("refuses a field the list cannot sort by, or a malformed sort", async () => {
    for (const sort of ["firstName", "passwordHash", "name:sideways", "name;drop", ":asc"]) {
      const res = await request("GET", `${U}/students?sort=${encodeURIComponent(sort)}`);
      assert.equal(res.status, 400, `${sort}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, "VALIDATION_ERROR");
      assert.equal(res.body.error.details[0].field, "sort");
    }
    const res = await request("GET", "/api/v1/finance/invoices?sort=nothing");
    assert.match(res.body.error.details[0].message, /can sort by invoiceNumber, student, issueDate, dueDate/);
  });

  it("names the free-text filter `search` on books and stock items, keeping `q` as an alias", async () => {
    const books = await list("/api/v1/library/books", "");
    const word = books[0].title.split(" ")[0];
    const bySearch = await list("/api/v1/library/books", `search=${encodeURIComponent(word)}`);
    const byQ = await list("/api/v1/library/books", `q=${encodeURIComponent(word)}`);
    assert.ok(bySearch.length > 0 && bySearch.length < books.length + 1);
    assert.deepEqual(
      bySearch.map(b => b.id),
      byQ.map(b => b.id)
    );

    const items = await list("/api/v1/inventory/items", "");
    const sku = items[0].sku;
    const itemSearch = await list("/api/v1/inventory/items", `search=${encodeURIComponent(sku)}`);
    assert.ok(itemSearch.some(i => i.id === items[0].id));
    assert.ok(itemSearch.length < items.length || items.length === 1);
    assert.deepEqual(
      itemSearch.map(i => i.id),
      (await list("/api/v1/inventory/items", `q=${encodeURIComponent(sku)}`)).map(i => i.id)
    );
  });
});

/* ?search= on the people lists the pickers query as people type (AUD-022): students already had
   it; parents, staff, teachers and accounts now search the account's name, email and phone and
   the profile's code, a page at a time, so no picker has to load a whole directory. */
describe("People search", () => {
  const firstOf = async path => (await get(`${path}?limit=1&sort=createdAt`)).data[0];
  const ids = async (path, search, extra = "") =>
    (await get(`${path}?limit=20&search=${encodeURIComponent(search)}${extra}`)).data.map(r => r.id);

  it("finds parents, staff and teachers by part of the name, email, phone or code", async () => {
    for (const [path, code] of [
      [`${U}/parents`, "parentCode"],
      [`${U}/staff`, "employeeCode"],
      [`${U}/teachers`, "employeeCode"]
    ]) {
      const one = await firstOf(path);
      const total = (await get(`${path}?limit=1`)).meta.total;
      for (const search of [
        one.user.lastName.slice(0, 4).toUpperCase(),
        `${one.user.firstName} ${one.user.lastName}`,
        one.user.email.split("@")[0],
        one[code].toLowerCase()
      ]) {
        const found = await ids(path, search);
        assert.ok(found.includes(one.id), `${path}?search=${search} misses ${one.id}`);
        assert.ok(found.length <= 20);
      }
      const nobody = await get(`${path}?search=${encodeURIComponent("zz-nobody-zz")}`);
      assert.equal(nobody.meta.total, 0);
      assert.ok(total > 0);
    }
  });

  it("keeps the staff role filter and the sort with a search, and treats % and _ literally", async () => {
    const staff = (await get(`${U}/staff?limit=100`)).data;
    const one = staff[0];
    const role = one.user.role;
    const found = (await get(`${U}/staff?search=${encodeURIComponent(one.user.firstName)}&role=${role}&sort=name`))
      .data;
    assert.ok(found.some(s => s.id === one.id));
    assert.ok(found.every(s => s.user.role === role));
    assert.equal((await get(`${U}/parents?search=%25`)).meta.total, 0);
    assert.equal((await get(`${U}/teachers?search=_`)).meta.total, 0);
  });

  it("searches accounts by name or email", async () => {
    const accounts = (await get(`${U}?limit=5&sort=email`)).data;
    const one = accounts[accounts.length - 1];
    const found = (await get(`${U}?search=${encodeURIComponent(one.email)}`)).data;
    assert.deepEqual(
      found.map(a => a.id),
      [one.id]
    );
    assert.ok((await get(`${U}?search=${encodeURIComponent(one.firstName)}`)).data.some(a => a.id === one.id));
  });
});

/* The library's school-wide report lists come a page at a time as JSON (AUD-108); the totals
   still count every row and the spreadsheet still has every row */
describe("Report paging", () => {
  it("pages current loans, overdue books, fines outstanding and inactive borrowers", async () => {
    const R = "/api/v1/library/reports";
    const today = new Date().toISOString().slice(0, 10);
    for (const [path, rows] of [
      ["current-loans", "loans"],
      ["overdue", "loans"],
      ["fines-outstanding", "borrowers"],
      [`inactive-borrowers?since=${today}`, "borrowers"]
    ]) {
      const sep = path.includes("?") ? "&" : "?";
      const whole = await get(`${R}/${path}${sep}limit=100`);
      const total = whole.data[rows].length;
      assert.equal(whole.meta.total, total, path);
      assert.equal(whole.meta.limit, 100);
      if (total < 2) continue;
      const first = await get(`${R}/${path}${sep}limit=1`);
      const second = await get(`${R}/${path}${sep}limit=1&page=2`);
      assert.equal(first.data[rows].length, 1);
      assert.equal(first.meta.totalPages, total);
      assert.notDeepEqual(first.data[rows][0], second.data[rows][0]);
      /* The summary still covers every row */
      for (const key of ["count", "overdue", "total", "finesAccrued"])
        if (key in whole.data) assert.deepEqual(first.data[key], whole.data[key], `${path} ${key}`);
    }
    const defaults = await get(`${R}/current-loans`);
    assert.equal(defaults.meta.limit, 50);
    await get(`${R}/current-loans?limit=101`, {}, 400);
    const csv = await request("GET", `${R}/current-loans?format=csv&limit=1`);
    const lines = csv.buffer.toString().trim().split("\n");
    assert.equal(lines.length - 1, defaults.data.count, "the file has every loan");
  });
});
