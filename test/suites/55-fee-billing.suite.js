import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, todayIn } from "../../src/common/utils/date.util.js";
import { h, world, request, get, patch, post, settleJobs } from "../helpers/harness.js";
import { pdfText } from "../helpers/pdf.js";

/* AUD-032: what the fee engine bills besides a class's structure. Ad hoc charges for one
   student or a set, transport and hostel from their assignments, opening balances and
   arrears carried into the next year; and the books still agree with the invoices. */

const F = "/api/v1/finance";
const today = todayIn("Asia/Kolkata");
const scalar = async (query, params = []) => Number((await h.pool.query(query, params)).rows[0].value ?? 0);

/* The general ledger's receivables against the open invoices, per student */
export const receivablesMismatches = async () =>
  (
    await h.pool.query(
      `WITH ledger AS (
         SELECT l.student_id, sum(l.debit - l.credit) AS amount FROM journal_lines l
         JOIN ledger_accounts a ON a.id = l.account_id
         WHERE l.tenant_id = $1 AND a.system_key = 'RECEIVABLES' GROUP BY l.student_id),
       books AS (
         SELECT student_id, sum(balance) AS amount FROM invoices
         WHERE tenant_id = $1 AND is_active AND status IN ('ISSUED', 'PARTIALLY_PAID') GROUP BY student_id)
       SELECT coalesce(ledger.student_id, books.student_id) AS student_id, ledger.amount AS ledger, books.amount AS books
       FROM ledger FULL JOIN books ON books.student_id = ledger.student_id
       WHERE coalesce(ledger.amount, 0) <> coalesce(books.amount, 0)`,
      [h.tenant.id]
    )
  ).rows;

describe("fee billing: ad hoc charges (AUD-032)", () => {
  it("bills one student or a chosen set with fee heads, amounts and a due date", async () => {
    world.uniformHead = (await post(`${F}/fee-heads`, { name: "Uniform", code: "UNIFORM" })).data;
    world.fineHead = (await post(`${F}/fee-heads`, { name: "Fine", code: "FINE" })).data;
    const dueDate = addDays(today, 10);
    const res = await post(
      `${F}/invoices`,
      {
        studentIds: [world.s1.id, world.s2.id],
        dueDate,
        lines: [
          { feeHeadId: world.uniformHead.id, amount: 1200 },
          { feeHeadId: world.fineHead.id, description: "Library book damaged", amount: 150.5 }
        ],
        notes: "Winter uniform"
      },
      { as: h.tokens.accountant }
    );
    assert.equal(res.message, "2 invoices issued");
    assert.equal(res.data.created, 2);
    assert.equal(res.data.invoices[0].total, 1350.5);
    world.adHocInvoice = res.data.invoices.find(i => i.studentId === world.s1.id);

    const invoice = (await get(`${F}/invoices/${world.adHocInvoice.id}`)).data;
    assert.equal(invoice.kind, "AD_HOC");
    assert.equal(invoice.feeStructureId, null);
    assert.equal(invoice.dueDate, dueDate);
    assert.deepEqual(invoice.lines.map(l => [l.description, l.amount, l.lineType]).sort(), [
      ["Library book damaged", 150.5, "FEE"],
      ["Uniform", 1200, "FEE"]
    ]);

    /* Posted like any invoice: Dr receivables / Cr each head's income */
    const income = await scalar(
      `SELECT coalesce(sum(l.credit), 0) AS value FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.source_id = $1 AND a.name LIKE '%Uniform%'`,
      [world.adHocInvoice.id]
    );
    assert.equal(income, 1200);
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("checks who may charge, the students, heads and dates", async () => {
    const body = {
      studentIds: [world.s1.id],
      dueDate: addDays(today, 5),
      lines: [{ feeHeadId: world.uniformHead.id, amount: 10 }]
    };
    assert.equal((await request("POST", `${F}/invoices`, { as: h.tokens.office, body })).status, 403);
    const early = await request("POST", `${F}/invoices`, { body: { ...body, dueDate: addDays(today, -1) } });
    assert.equal(early.status, 422);
    assert.equal(early.body.message, "dueDate cannot be before the issue date");
    const head = await request("POST", `${F}/invoices`, {
      body: { ...body, lines: [{ feeHeadId: world.s1.id, amount: 10 }] }
    });
    assert.equal(head.status, 422);
    const cents = await request("POST", `${F}/invoices`, {
      body: { ...body, lines: [{ feeHeadId: world.uniformHead.id, amount: 10.555 }] }
    });
    assert.equal(cents.status, 400);
  });

  it("shows the charges to the family, in the lists and on the receipt as their own lines", async () => {
    const statement = (await get(`/api/v1/me/students/${world.s1.id}/fees`, { as: h.tokens.mother })).data;
    assert.ok(statement.invoices.some(i => i.id === world.adHocInvoice.id && i.kind === "AD_HOC"));

    const listed = await get(`${F}/invoices?kind=AD_HOC&studentId=${world.s1.id}`);
    assert.deepEqual(
      listed.data.map(i => i.id),
      [world.adHocInvoice.id]
    );

    const paid = await post(
      `${F}/invoices/${world.adHocInvoice.id}/payments`,
      { amount: 1350.5, method: "CASH" },
      { as: h.tokens.office }
    );
    assert.equal(paid.data.invoice.status, "PAID");
    const receipt = await request("GET", `${F}/payments/${paid.data.id}/receipt`);
    const text = pdfText(receipt.buffer);
    assert.match(text, /\(Charges,\s*due /);
    assert.doesNotMatch(text, /Installment plan/);
    assert.match(text, /Uniform/);
    assert.match(text, /Library book damaged/);
  });
});

describe("fee billing: transport and hostel from assignments and allocations (AUD-032)", () => {
  const T = "/api/v1/transport";
  const HS = "/api/v1/hostel";
  const t = {};
  /* Other suites seat students on buses and in beds too: these tests bill their own riders */
  const riders = () => [t.b1.id, t.b2.id];
  const invoiceOf = async (structureId, studentId) =>
    (
      await h.pool.query(
        `SELECT id, invoice_number, total::float AS total, status FROM invoices
          WHERE fee_structure_id = $1 AND student_id = $2 AND status <> 'CANCELLED' ORDER BY due_date`,
        [structureId, studentId]
      )
    ).rows;

  it("prices stops by fee slab or their own fee, and keeps a slab that stops use", async () => {
    const admit = async key =>
      (
        await post("/api/v1/users/students", {
          user: { firstName: `Rider${key}`, lastName: "Billing", email: `rider${key}@test.school` },
          parents: [],
          noGuardianReason: "Test pupil",
          enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
        })
      ).data;
    t.b1 = await admit(1);
    t.b2 = await admit(2);
    t.b3 = await admit(3);
    world.rider2 = t.b2;

    t.slab = (await post(`${T}/fee-slabs`, { name: "Up to 5 km", monthlyFee: 1000 })).data;
    await post(`${T}/fee-slabs`, { name: "Up to 5 km", monthlyFee: 5 }, {}, 409);
    await post(`${T}/fee-slabs`, { name: "Zone X", monthlyFee: 5 }, { as: h.tokens.teacher }, 403);
    const bus = (await post(`${T}/vehicles`, { registrationNumber: "KA09BL0001", capacity: 30 })).data;
    const route = await post(`${T}/routes`, {
      name: "Billing Loop",
      vehicleId: bus.id,
      stops: [
        { name: "Near", feeSlabId: t.slab.id, monthlyFee: 99 },
        { name: "Far", monthlyFee: 1500 }
      ]
    });
    t.route = route.data;
    const [near, far] = t.route.stops;
    assert.deepEqual(
      [near.effectiveMonthlyFee, far.effectiveMonthlyFee, near.feeSlab.name],
      [1000, 1500, "Up to 5 km"]
    );
    t.near = near;
    t.far = far;
    const stranger = await request("POST", `${T}/routes`, {
      body: { name: "Stray", stops: [{ name: "S", feeSlabId: crypto.randomUUID() }] }
    });
    assert.equal(stranger.body.message, "feeSlabId does not refer to an existing fee slab");
    const inUse = await request("DELETE", `${T}/fee-slabs/${t.slab.id}`);
    assert.equal(inUse.status, 409);
    assert.match(inUse.body.message, /1 stop is priced by Up to 5 km/);
    assert.equal((await get(`${T}/fee-slabs`)).data.find(s => s.id === t.slab.id).stops, 1);
  });

  it("bills each installment's months at the stop's fee, by the pro-rata rule for part months", async () => {
    await post(`${T}/assignments`, {
      studentId: t.b1.id,
      routeId: t.route.id,
      stopId: t.near.id,
      startDate: "2026-06-01"
    });
    t.b2Seat = (
      await post(`${T}/assignments`, {
        studentId: t.b2.id,
        routeId: t.route.id,
        stopId: t.far.id,
        startDate: "2026-07-16"
      })
    ).data;
    t.b1Seat = (await get(`${T}/assignments?studentId=${t.b1.id}&status=ACTIVE`)).data[0];

    const rule = await patch(`${F}/settings`, { prorataRule: "DAILY" });
    assert.equal(rule.data.prorataRule, "DAILY");
    await patch(`${F}/settings`, { prorataRule: "WEEKLY" }, {}, 400);

    t.busHead = (await post(`${F}/fee-heads`, { name: "Bus fee", code: "BUS" })).data;
    t.plan = (
      await post(`${F}/installment-plans`, {
        name: "Bus terms",
        installments: [
          { name: "Bus term 1", dueDate: "2026-06-10", sharePercent: 50 },
          { name: "Bus term 2", dueDate: "2026-10-10", sharePercent: 50 }
        ]
      })
    ).data;
    const base = {
      name: "Bus fee 2026-27",
      kind: "TRANSPORT",
      feeHeadId: t.busHead.id,
      installmentPlanIds: [t.plan.id],
      defaultInstallmentPlanId: t.plan.id,
      chargesLateFee: false
    };
    /* No items on a transport structure, and a class structure needs them */
    await post(`${F}/fee-structures`, { ...base, items: [{ feeHeadId: t.busHead.id, amount: 100 }] }, {}, 400);
    await post(`${F}/fee-structures`, { ...base, kind: "CLASS", feeHeadId: undefined }, {}, 400);
    t.bus = (await post(`${F}/fee-structures`, base)).data;
    assert.deepEqual([t.bus.kind, t.bus.feeHead.name, t.bus.totalAmount], ["TRANSPORT", "Bus fee", null]);
    /* A second transport structure would bill every rider again: one a year */
    const second = await request("POST", `${F}/fee-structures`, { body: { ...base, name: "Bus fee (copy)" } });
    assert.equal(second.status, 409);
    assert.equal(
      second.body.message,
      "2026-27 already has a transport fee structure (Bus fee 2026-27). It bills every rider by month, " +
        "so a second one would bill them twice; edit or remove that one instead"
    );
    const items = await request("PATCH", `${F}/fee-structures/${t.bus.id}`, {
      body: { items: [{ feeHeadId: t.busHead.id, amount: 100 }] }
    });
    assert.equal(items.status, 422);

    /* Term 1 covers June to September: b1 rides all of it at the slab's 1000; b2 joins on
       16 July, so July is 16 of 31 days at 1500 (DAILY), then August and September */
    const issued = await post(`${F}/invoices/generation`, {
      feeStructureId: t.bus.id,
      studentIds: riders(),
      throughDate: "2026-06-30"
    });
    assert.equal(issued.data.created, 2);
    const total = id => issued.data.invoices.find(i => i.studentId === id).total;
    assert.equal(total(t.b1.id), 4000);
    assert.equal(total(t.b2.id), 3774.19);
    const b2Invoice = (await get(`${F}/invoices/${issued.data.invoices.find(i => i.studentId === t.b2.id).id}`)).data;
    assert.equal(b2Invoice.lines.length, 1);
    assert.equal(
      b2Invoice.lines[0].description,
      "Bus fee (Bus term 1): Billing Loop, Far; part month: 2026-07 16/31 days"
    );
    assert.equal(b2Invoice.lines[0].feeHeadId, t.busHead.id);

    const again = await post(`${F}/invoices/generation`, {
      feeStructureId: t.bus.id,
      studentIds: riders(),
      throughDate: "2026-06-30"
    });
    assert.deepEqual([again.data.created, again.data.skipped], [0, 2]);
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("re-prices unpaid invoices when a student leaves, and bills nothing for months not used", async () => {
    await post(`${T}/assignments/${t.b1Seat.id}/end`, { endDate: "2026-08-15" }, {}, 200);
    await settleJobs();
    /* June and July in full, then 15 of 31 August days */
    const [term1] = await invoiceOf(t.bus.id, t.b1.id);
    assert.equal(term1.total, 2483.87);

    /* Term 2 (October to March): nothing for b1, six months for b2 */
    const rest = await post(`${F}/invoices/generation`, { feeStructureId: t.bus.id, studentIds: riders() });
    assert.deepEqual([rest.data.created, rest.data.skipped], [1, 2]);
    assert.equal(rest.data.invoices[0].studentId, t.b2.id);
    assert.equal(rest.data.invoices[0].total, 9000);
    assert.equal((await invoiceOf(t.bus.id, t.b1.id)).length, 1);

    /* A seat changed on its first day bills only the new stop: 1 October is not charged at
       both stops (B19). Term 2 is six months at the slab's 1000. */
    const mover = (
      await post("/api/v1/users/students", {
        user: { firstName: "Rider4", lastName: "Billing", email: "rider4@test.school" },
        parents: [],
        noGuardianReason: "Test pupil",
        enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
      })
    ).data;
    const farSeat = (
      await post(`${T}/assignments`, {
        studentId: mover.id,
        routeId: t.route.id,
        stopId: t.far.id,
        startDate: "2026-10-01"
      })
    ).data;
    const nearSeat = (
      await post(`${T}/assignments/${farSeat.id}/change`, {
        routeId: t.route.id,
        stopId: t.near.id,
        effectiveDate: "2026-10-01"
      })
    ).data;
    assert.equal(nearSeat.stop.effectiveMonthlyFee, 1000);
    const seats = (await get(`${T}/assignments?studentId=${mover.id}`)).data;
    assert.deepEqual(
      seats.map(a => [a.stop.name, a.startDate, a.endDate]),
      [["Near", "2026-10-01", null]]
    );
    await post(`${F}/invoices/generation`, { feeStructureId: t.bus.id, studentIds: [mover.id] });
    assert.deepEqual(
      (await invoiceOf(t.bus.id, mover.id)).map(i => i.total),
      [6000]
    );

    /* Only students with transport are billed */
    const stranger = await request("POST", `${F}/invoices/generation`, {
      body: { feeStructureId: t.bus.id, studentIds: [t.b3.id] }
    });
    assert.equal(stranger.status, 422);
    assert.equal(stranger.body.message, "1 of the students have no transport assignment in this year");
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("bills hostel stays at the room's monthly fee and re-prices when the bed is vacated", async () => {
    await patch(`${F}/settings`, { prorataRule: "DAILY" });
    const hostel = (await post(`${HS}/hostels`, { name: "Billing House", residentGender: "COED" })).data;
    const room = (
      await post(`${HS}/rooms`, {
        hostelId: hostel.id,
        roomNumber: "B1",
        capacity: 2,
        roomType: "AC",
        monthlyFee: 3000
      })
    ).data;
    const stay = (await post(`${HS}/allocations`, { studentId: t.b1.id, roomId: room.id, fromDate: "2026-06-01" }))
      .data;

    t.hostelHead = (await post(`${F}/fee-heads`, { name: "Hostel fee", code: "HOSTEL" })).data;
    t.hostel = (
      await post(`${F}/fee-structures`, {
        name: "Hostel 2026-27",
        kind: "HOSTEL",
        feeHeadId: t.hostelHead.id,
        installmentPlanIds: [t.plan.id],
        defaultInstallmentPlanId: t.plan.id
      })
    ).data;
    const secondHostel = await request("POST", `${F}/fee-structures`, {
      body: {
        name: "Hostel (copy)",
        kind: "HOSTEL",
        feeHeadId: t.hostelHead.id,
        installmentPlanIds: [t.plan.id],
        defaultInstallmentPlanId: t.plan.id
      }
    });
    assert.equal(secondHostel.status, 409);
    assert.match(secondHostel.body.message, /^2026-27 already has a hostel fee structure \(Hostel 2026-27\)/);
    const issued = await post(`${F}/invoices/generation`, {
      feeStructureId: t.hostel.id,
      studentIds: [t.b1.id],
      throughDate: "2026-06-30"
    });
    assert.equal(issued.data.created, 1);
    assert.equal(issued.data.invoices[0].total, 12000);
    const invoice = (await get(`${F}/invoices/${issued.data.invoices[0].id}`)).data;
    assert.equal(invoice.lines[0].description, "Hostel fee (Bus term 1): Billing House, room B1 (AC)");

    await post(`${HS}/allocations/${stay.id}/vacate`, { vacatedOn: "2026-09-10" }, {}, 200);
    await settleJobs();
    /* June to August in full, then 10 of 30 September days */
    assert.equal((await invoiceOf(t.hostel.id, t.b1.id))[0].total, 10000);
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("shows transport and hostel invoices to the family and in the defaulter lists", async () => {
    const report = (
      await get(`/api/v1/reports/dashboards/fees?from=2026-01-01&to=2027-12-31`, { as: h.tokens.accountant })
    ).data;
    const row = report.defaulters.find(d => d.studentId === t.b2.id);
    assert.ok(row, "b2 owes transport fees");
    assert.deepEqual([row.overdue, row.invoices], [12774.19, 2]);
    const statement = (await get(`${F}/students/${t.b2.id}/statement`, { as: h.tokens.accountant })).data;
    assert.deepEqual(statement.invoices.map(i => [i.kind, i.total]).sort(), [
      ["STRUCTURE", 3774.19],
      ["STRUCTURE", 9000]
    ]);
  });

  it("prices transport the same way in a background run, batch by batch (AUD-021)", async () => {
    const { generationLimits } = await import("../../src/modules/finance/invoices/services/invoiceIssuing.service.js");
    const saved = { ...generationLimits };
    Object.assign(generationLimits, { batchStudents: 1 });
    try {
      const admit = async key =>
        (
          await post("/api/v1/users/students", {
            user: { firstName: `Runner${key}`, lastName: "Billing", email: `runner${key}@test.school` },
            parents: [],
            noGuardianReason: "Test pupil",
            enrollment: { academicYearId: world.y1.id, sectionId: world.s1A.id }
          })
        ).data;
      const [r1, r2] = [await admit(1), await admit(2)];
      await post(`${T}/assignments`, {
        studentId: r1.id,
        routeId: t.route.id,
        stopId: t.near.id,
        startDate: "2026-06-01"
      });
      await post(`${T}/assignments`, {
        studentId: r2.id,
        routeId: t.route.id,
        stopId: t.far.id,
        startDate: "2026-07-16"
      });
      /* The year's one transport structure */
      const structure = t.bus;

      const queued = await request("POST", `${F}/invoices/generation`, {
        body: { feeStructureId: structure.id, studentIds: [r1.id, r2.id], throughDate: "2026-06-30", background: true }
      });
      assert.equal(queued.status, 202, JSON.stringify(queued.body));
      await settleJobs();
      const run = (await get(`${F}/invoices/generation-runs/${queued.body.data.id}`)).data;
      assert.deepEqual([run.status, run.studentsDone, run.created], ["COMPLETED", 2, 2]);
      /* The same lines as an inline generation: the slab's 1000 for June to September, and
         16 of 31 July days at 1500 (DAILY) then August and September */
      const [first] = await invoiceOf(structure.id, r1.id);
      const [second] = await invoiceOf(structure.id, r2.id);
      assert.deepEqual([first.total, second.total], [4000, 3774.19]);
      const lines = (await get(`${F}/invoices/${second.id}`)).data.lines;
      assert.equal(lines[0].description, "Bus fee (Bus term 1): Billing Loop, Far; part month: 2026-07 16/31 days");
      assert.deepEqual(await receivablesMismatches(), []);
    } finally {
      Object.assign(generationLimits, saved);
    }
  });
});

describe("fee billing: opening balances and past payments brought in (AUD-031)", () => {
  const I = "/api/v1/administration/imports";
  const upload = (slug, csv, fields = {}, as = h.tokens.accountant) => {
    const form = new FormData();
    form.append("file", new Blob([csv], { type: "text/csv" }), `${slug}.csv`);
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    return request("POST", `${I}/${slug}`, { as, form });
  };
  const run = async (slug, csv, fields) => {
    const uploaded = await upload(slug, csv, fields);
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    await post(`${I}/${uploaded.body.data.id}/start`, {}, { as: h.tokens.accountant }, 202);
    await (await import("../helpers/harness.js")).settleJobs();
    return (await get(`${I}/${uploaded.body.data.id}`, { as: h.tokens.accountant })).data;
  };
  const asOf = addDays(today, -30);
  const balances = [
    "Adm No,Balance,Remarks",
    `${world.s1?.admissionNumber ?? "ADM26-0001"},"4,500.00",Fees 2025-26`,
    "ADM26-0003,1000,",
    "NOPE-1,200,",
    "ADM26-0001,300,"
  ].join("\n");

  it("is for finance: the office cannot bring balances in", async () => {
    assert.equal((await upload("fee-balances", balances, {}, h.tokens.office)).status, 403);
  });

  it("dry-runs, then bills each balance as previous dues dated as of the balance", async () => {
    const uploaded = await upload("fee-balances", balances, { asOfDate: asOf });
    assert.equal(uploaded.status, 201);
    assert.deepEqual(uploaded.body.data.missingRequired, []);
    const dry = await post(`${I}/${uploaded.body.data.id}/dry-run`, {}, { as: h.tokens.accountant }, 200);
    assert.deepEqual([dry.data.dryRun.wouldCreate, dry.data.dryRun.wouldSkip, dry.data.dryRun.failed], [2, 0, 2]);
    assert.deepEqual(
      dry.data.dryRun.rowErrors.map(e => e.message),
      /* Kept without the rows' data (numbers masked, AUD-066) */
      ["No student has admission number NOPE-1", "Admission number ADM[number] is also on row 2 of this file"]
    );
    await post(`${I}/${uploaded.body.data.id}/start`, {}, { as: h.tokens.accountant }, 202);
    await (await import("../helpers/harness.js")).settleJobs();
    const job = (await get(`${I}/${uploaded.body.data.id}`, { as: h.tokens.accountant })).data;
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [2, 0, 2]);
    assert.deepEqual(job.summary.openingBalances, { invoices: 2, total: 5500, asOfDate: asOf });

    const listed = await get(`${F}/invoices?kind=OPENING_BALANCE&studentId=${world.s1.id}`);
    assert.equal(listed.data.length, 1);
    const invoice = listed.data[0];
    world.openingInvoice = invoice;
    assert.deepEqual([invoice.total, invoice.issueDate, invoice.dueDate, invoice.isOverdue], [4500, asOf, asOf, true]);
    assert.deepEqual(
      invoice.lines.map(l => [l.description, l.lineType, l.feeHead.name]),
      [["Fees 2025-26", "OPENING_BALANCE", "Previous dues"]]
    );

    /* Dr receivables / Cr 3000 opening balance equity, on the date of the balance: no income */
    const { rows } = await h.pool.query(
      `SELECT e.entry_date::text AS date, a.code, l.debit::float AS debit, l.credit::float AS credit
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.source_id = $1 ORDER BY a.code`,
      [invoice.id]
    );
    assert.deepEqual(rows, [
      { date: asOf, code: "1100", debit: 4500, credit: 0 },
      { date: asOf, code: "3000", debit: 0, credit: 4500 }
    ]);
    assert.deepEqual(await receivablesMismatches(), []);
  });

  it("shows previous dues to the family and in the defaulter lists", async () => {
    const statement = (await get(`/api/v1/me/students/${world.s1.id}/fees`, { as: h.tokens.mother })).data;
    const opening = statement.invoices.find(i => i.kind === "OPENING_BALANCE");
    assert.equal(opening.lines[0].lineType, "OPENING_BALANCE");
    const report = (
      await get(`/api/v1/reports/dashboards/fees?from=2026-01-01&to=2027-12-31`, { as: h.tokens.accountant })
    ).data;
    const s1 = report.defaulters.find(d => d.studentId === world.s1.id);
    assert.ok(s1 && s1.overdue >= 4500);
  });

  it("skips balances already brought in, and refuses a different amount for the same student", async () => {
    const again = await run("fee-balances", balances, { asOfDate: asOf });
    assert.deepEqual([again.succeeded, again.skipped, again.failed], [0, 2, 2]);
    const changed = await run("fee-balances", "admissionNumber,amount\nADM26-0001,999", { asOfDate: asOf });
    assert.equal(changed.failed, 1);
    assert.match(
      changed.rowErrors[0].message,
      /already has an opening balance of 4500.00 \(INV\[number\]\); cancel it/
    );
  });

  it("keeps past payments for reference on the statement, once", async () => {
    const csv = [
      "Admission No,Payment Date,Amount Paid,Receipt No,Mode,Particulars",
      "ADM26-0001,2025-07-10,12500,R/2025/0911,Cash,Term 1 fees",
      "ADM26-0001,2025-11-10,8000,R/2025/1402,Cheque,Term 2 fees",
      `ADM26-0001,${addDays(today, 2)},100,R/X,Cash,`
    ].join("\n");
    const job = await run("past-payments", csv);
    assert.deepEqual([job.succeeded, job.skipped, job.failed], [2, 0, 1]);
    assert.equal(job.rowErrors[0].message, "paidOn cannot be in the future");
    assert.deepEqual(job.summary.pastPayments, { recorded: 2, total: 20500 });

    const statement = (await get(`/api/v1/me/students/${world.s1.id}/fees`, { as: h.tokens.mother })).data;
    assert.deepEqual(
      statement.pastPayments.map(p => [p.paidOn, p.amount, p.receiptNumber]),
      [
        ["2025-11-10", 8000, "R/2025/1402"],
        ["2025-07-10", 12500, "R/2025/0911"]
      ]
    );
    const before = await scalar("SELECT count(*) AS value FROM journal_entries");
    const again = await run("past-payments", csv);
    assert.deepEqual([again.succeeded, again.skipped], [0, 2]);
    assert.equal(await scalar("SELECT count(*) AS value FROM journal_entries"), before, "never posted");
  });
});

describe("fee billing: arrears carried into the next year (AUD-032)", () => {
  const t = {};
  const carry = (body, status = 201) =>
    post(
      `${F}/invoices/carry-forward`,
      { fromAcademicYearId: world.y1.id, toAcademicYearId: world.y2.id, ...body },
      {},
      status
    );
  const statusOf = async id => (await h.pool.query("SELECT status FROM invoices WHERE id = $1", [id])).rows[0].status;

  it("dry-runs, then moves each student's unpaid balances into one previous-dues invoice of the new year", async () => {
    const rider = world.rider2;
    const open = (await get(`${F}/students/${rider.id}/statement?academicYearId=${world.y1.id}`)).data.invoices;
    t.old = open.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    await post(`${F}/invoices/${t.old[0].id}/payments`, { amount: 1000, method: "CASH" }, { as: h.tokens.accountant });

    const dry = await post(
      `${F}/invoices/carry-forward`,
      { fromAcademicYearId: world.y1.id, toAcademicYearId: world.y2.id, studentIds: [rider.id], dryRun: true },
      {},
      200
    );
    assert.equal(dry.message, "Dry run: 2 invoices of 1 student, ₹11,774.19 in all would be carried forward");
    assert.equal(await statusOf(t.old[0].id), "PARTIALLY_PAID");

    const backwards = await request("POST", `${F}/invoices/carry-forward`, {
      body: { fromAcademicYearId: world.y2.id, toAcademicYearId: world.y1.id, dueDate: "2027-06-30" }
    });
    assert.equal(backwards.status, 422);
    assert.equal(backwards.body.message, "Dues are carried into a later year: 2026-27 does not come after 2027-28");
    await post(
      `${F}/invoices/carry-forward`,
      { fromAcademicYearId: world.y1.id, toAcademicYearId: world.y2.id, dueDate: "2027-06-30" },
      { as: h.tokens.office },
      403
    );

    const done = await carry({ studentIds: [rider.id], dueDate: "2027-06-30" });
    assert.equal(done.message, "Carried forward 2 invoices of 1 student, ₹11,774.19 in all");
    t.arrears = done.data.carried[0].arrearsInvoice;
    const arrears = (await get(`${F}/invoices/${t.arrears.id}`)).data;
    assert.deepEqual(
      [arrears.kind, arrears.academicYearId, arrears.total, arrears.dueDate],
      ["ARREARS", world.y2.id, 11774.19, "2027-06-30"]
    );
    assert.deepEqual(
      arrears.lines.map(l => [l.lineType, l.carriedFromInvoiceId, l.amount]),
      [
        ["PREVIOUS_DUES", t.old[0].id, 2774.19],
        ["PREVIOUS_DUES", t.old[1].id, 9000]
      ]
    );
    assert.match(arrears.lines[0].description, /^Previous dues: INV\d{2}-\d+ \(2026-27, due 2026-06-10\)$/);
    for (const old of t.old) {
      const row = (await get(`${F}/invoices/${old.id}`)).data;
      assert.deepEqual([row.status, row.carriedForwardToInvoiceId], ["CARRIED_FORWARD", t.arrears.id]);
    }

    /* The receivable moved, none was added: one entry on the books, Dr and Cr the same student */
    const entry = (
      await h.pool.query(
        `SELECT e.narration, count(l.id)::int AS lines, sum(l.debit)::float AS debit FROM journal_entries e
           JOIN journal_lines l ON l.entry_id = e.id WHERE e.source_id = $1 AND e.event = 'carried-forward'
          GROUP BY e.id`,
        [t.arrears.id]
      )
    ).rows[0];
    assert.deepEqual([entry.lines, entry.debit], [3, 11774.19]);
    assert.match(entry.narration, /carried forward to INV/);
    assert.deepEqual(await receivablesMismatches(), []);

    /* Nothing is left to carry */
    const again = await carry({ studentIds: [rider.id], dueDate: "2027-06-30" });
    assert.equal(again.data.students, 0);
  });

  it("pays the dues in the new year only, and keeps the old year's statement from counting them twice", async () => {
    const rider = world.rider2;
    const old = await request("POST", `${F}/invoices/${t.old[1].id}/payments`, {
      body: { amount: 10, method: "CASH" }
    });
    assert.equal(old.status, 422);
    assert.match(old.body.message, /carried forward to a later year's invoice: pay that one instead/);

    const before = (await get(`${F}/students/${rider.id}/statement?academicYearId=${world.y1.id}`)).data.totals;
    assert.deepEqual([before.balance, before.carriedForward], [0, 11774.19]);
    const next = (await get(`${F}/students/${rider.id}/statement?academicYearId=${world.y2.id}`)).data;
    assert.equal(next.totals.balance, 11774.19);
    assert.equal(next.invoices[0].kind, "ARREARS");

    /* The year's dashboard shows what moved on, apart from what is still owed here */
    const { fees } = (await get("/api/v1/reports/dashboards/overview")).data;
    assert.ok(fees.carriedForward >= 11774.19);
  });

  it("cancelling the arrears invoice reopens the old invoices", async () => {
    const direct = await request("POST", `${F}/invoices/${t.old[0].id}/cancellation`, { body: { reason: "Oops" } });
    assert.equal(direct.status, 409);
    const cancelled = await post(
      `${F}/invoices/${t.arrears.id}/cancellation`,
      { reason: "Carried by mistake" },
      {},
      200
    );
    assert.match(cancelled.message, /^Invoice cancelled successfully; INV.+ open again$/);
    assert.equal(await statusOf(t.old[0].id), "PARTIALLY_PAID");
    assert.equal(await statusOf(t.old[1].id), "ISSUED");
    assert.deepEqual(await receivablesMismatches(), []);
  });
});
