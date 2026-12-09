import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, post, person } from "../helpers/harness.js";

/* Success paths of the routes no other suite got a 2xx from (AUD-093; the list comes from
   `npm run test:e2e -- --route-coverage`). Each test makes its own records and changes or
   removes only those, so the suites after it see the school as it was. */

const A = "/api/v1/academics";
const F = "/api/v1/finance";
const C = "/api/v1/communication";
const T = "/api/v1/transport";
const I = "/api/v1/inventory";
const HR = "/api/v1/hr";
const MY = "/api/v1/helpdesk/me";
const t = {};
const tag = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");

/* 2026-27 explicitly: by the time this suite runs in a full run, 2027-28 is the current year */
const inY1 = () => ({ headers: { "x-academic-year-id": world.y1.id } });

const ok = async (method, url, body, status = 200) => {
  const res = await request(method, url, { body, ...inY1() });
  assert.equal(res.status, status, `${method} ${url} -> ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};

const classFor = async level => {
  const existing = (await get(`${A}/classes?limit=100`)).data.find(c => c.level === level);
  return existing ?? (await post(`${A}/classes`, { level })).data;
};

describe("route success: academics structure", () => {
  it("edits a teacher's profile", async () => {
    const teacher = (await post("/api/v1/users/teachers", { user: person(`rs-teacher-${tag}`) })).data;
    const edited = await ok("PATCH", `/api/v1/users/teachers/${teacher.id}`, {
      department: "Science",
      designation: "Senior teacher",
      experienceYears: 7
    });
    assert.deepEqual(
      [edited.data.department, edited.data.designation, edited.data.experienceYears],
      ["Science", "Senior teacher", 7]
    );
    t.teacher = teacher;
  });

  it("adds and removes a class subject and a section subject", async () => {
    t.class = await classFor("GRADE_11");
    t.section = (await post(`${A}/sections`, { classId: t.class.id, sectionName: `R${tag.slice(0, 1)}` }, inY1())).data;
    t.subject = (await post(`${A}/subjects`, { subjectName: `Route Subject ${tag}`, subjectCode: `RS${tag}` })).data;

    const classSubject = (await post(`${A}/class-subjects`, { classId: t.class.id, subjectId: t.subject.id }, inY1()))
      .data;
    await ok("DELETE", `${A}/class-subjects/${classSubject.id}`);
    assert.ok(
      !(await get(`${A}/class-subjects?classId=${t.class.id}`, inY1())).data.some(cs => cs.id === classSubject.id)
    );

    const sectionSubject = (
      await post(`${A}/section-subjects`, { sectionId: t.section.id, subjectId: t.subject.id }, inY1())
    ).data;
    await ok("DELETE", `${A}/section-subjects/${sectionSubject.id}`);
    assert.ok(
      !(await get(`${A}/section-subjects?sectionId=${t.section.id}`, inY1())).data.some(
        ss => ss.id === sectionSubject.id
      )
    );
  });

  it("enrols a student into next year's section", async () => {
    const student = (
      await post(
        "/api/v1/users/students",
        {
          user: person(`rs-student-${tag}`),
          noGuardianReason: "Lives with a guardian to be named",
          enrollment: { academicYearId: world.y1.id, sectionId: t.section.id }
        },
        inY1()
      )
    ).data;
    const next = { headers: { "x-academic-year-id": world.y2.id } };
    const nextSection = (await post(`${A}/sections`, { classId: t.class.id, sectionName: `N${tag.slice(0, 1)}` }, next))
      .data;
    const res = await request("POST", `${A}/enrollments`, {
      ...next,
      body: { studentId: student.id, sectionId: nextSection.id }
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.sectionId, nextSection.id);
    assert.equal(res.body.data.academicYearId, world.y2.id);
  });

  it("edits and removes a period", async () => {
    const period = (
      await post(`${A}/periods`, { periodNumber: 15, name: "Late study", startTime: "17:00", endTime: "17:40" }, inY1())
    ).data;
    const edited = await ok("PATCH", `${A}/periods/${period.id}`, { name: "Evening study", endTime: "17:45" });
    assert.deepEqual([edited.data.name, edited.data.endTime.slice(0, 5)], ["Evening study", "17:45"]);
    await ok("DELETE", `${A}/periods/${period.id}`);
    assert.ok(!(await get(`${A}/periods?limit=100`, inY1())).data.some(p => p.id === period.id));
  });

  it("edits a grade scale", async () => {
    const scale = (
      await post(`${A}/grade-scales`, {
        name: `Route scale ${tag}`,
        bands: [
          { grade: "P", minPercent: 40, maxPercent: 100 },
          { grade: "F", minPercent: 0, maxPercent: 40, isPassing: false }
        ]
      })
    ).data;
    const edited = await ok("PATCH", `${A}/grade-scales/${scale.id}`, { name: `Pass or fail ${tag}` });
    assert.equal(edited.data.name, `Pass or fail ${tag}`);
  });
});

describe("route success: finance masters", () => {
  it("edits a fee head", async () => {
    const head = (await post(`${F}/fee-heads`, { name: `Route head ${tag}`, code: `RH${tag}` })).data;
    const edited = await ok("PATCH", `${F}/fee-heads/${head.id}`, { name: `Lab fee ${tag}` });
    assert.equal(edited.data.name, `Lab fee ${tag}`);
    t.feeHead = head;
  });

  it("removes an unused installment plan, concession and fee structure", async () => {
    const year = (await get(`/api/v1/academics/academic-years/${world.y1.id}`)).data;
    const plan = (
      await post(
        `${F}/installment-plans`,
        {
          name: `Route plan ${tag}`,
          installments: [{ name: "Once", dueDate: year.endDate, sharePercent: 100 }]
        },
        inY1()
      )
    ).data;
    const structure = (
      await post(
        `${F}/fee-structures`,
        {
          name: `Route structure ${tag}`,
          classId: t.class.id,
          items: [{ feeHeadId: t.feeHead.id, amount: 100 }],
          installmentPlanIds: [plan.id],
          defaultInstallmentPlanId: plan.id
        },
        inY1()
      )
    ).data;
    await ok("DELETE", `${F}/fee-structures/${structure.id}`);
    await ok("DELETE", `${F}/installment-plans/${plan.id}`);
    assert.equal((await request("GET", `${F}/installment-plans/${plan.id}`)).status, 404);

    const concession = (
      await post(`${F}/concessions`, {
        name: `Route concession ${tag}`,
        category: "OTHER",
        concessionType: "FIXED",
        value: 50
      })
    ).data;
    await ok("DELETE", `${F}/concessions/${concession.id}`);
    assert.equal((await request("GET", `${F}/concessions/${concession.id}`)).status, 404);
  });

  it("edits and removes a late-fee rule", async () => {
    const rule = (
      await post(`${F}/late-fee-rules`, {
        name: `Route late fee ${tag}`,
        slabs: [{ fromDay: 1, chargeType: "FIXED", amount: 25 }]
      })
    ).data;
    const edited = await ok("PATCH", `${F}/late-fee-rules/${rule.id}`, {
      graceDays: 3,
      slabs: [
        { fromDay: 1, toDay: 10, chargeType: "FIXED", amount: 25 },
        { fromDay: 11, chargeType: "FIXED", amount: 100 }
      ]
    });
    assert.equal(edited.data.graceDays, 3);
    assert.deepEqual(
      edited.data.slabs.map(s => [s.fromDay, s.toDay, s.amount]),
      [
        [1, 10, 25],
        [11, null, 100]
      ]
    );
    await ok("DELETE", `${F}/late-fee-rules/${rule.id}`);
    assert.equal((await request("GET", `${F}/late-fee-rules/${rule.id}`)).status, 404);
  });
});

describe("route success: communication, transport, inventory, payroll", () => {
  it("edits and removes a draft announcement", async () => {
    const draft = (
      await post(`${C}/announcements`, {
        title: `Route notice ${tag}`,
        body: "Draft",
        audience: { roles: ["TEACHER"] }
      })
    ).data;
    const edited = await ok("PATCH", `${C}/announcements/${draft.id}`, {
      title: `Staff meeting ${tag}`,
      body: "Friday 3pm"
    });
    assert.deepEqual([edited.data.title, edited.data.body], [`Staff meeting ${tag}`, "Friday 3pm"]);
    await ok("DELETE", `${C}/announcements/${draft.id}`);
    assert.equal((await request("GET", `${C}/announcements/${draft.id}`)).status, 404);
  });

  it("edits and removes a transport fee slab", async () => {
    const slab = (await post(`${T}/fee-slabs`, { name: `Route zone ${tag}`, monthlyFee: 700 })).data;
    const edited = await ok("PATCH", `${T}/fee-slabs/${slab.id}`, { monthlyFee: 750 });
    assert.equal(edited.data.monthlyFee, 750);
    await ok("DELETE", `${T}/fee-slabs/${slab.id}`);
    assert.ok(!(await get(`${T}/fee-slabs?limit=100`)).data.some(s => s.id === slab.id));
  });

  it("edits and removes an inventory category, and removes a vendor", async () => {
    const category = (await post(`${I}/categories`, { name: `Route category ${tag}` })).data;
    const edited = await ok("PATCH", `${I}/categories/${category.id}`, { description: "Sports kit" });
    assert.equal(edited.data.description, "Sports kit");
    await ok("DELETE", `${I}/categories/${category.id}`);
    assert.ok(!(await get(`${I}/categories?limit=100`)).data.some(c => c.id === category.id));

    const vendor = (await post(`${I}/vendors`, { name: `Route vendor ${tag}` })).data;
    await ok("DELETE", `${I}/vendors/${vendor.id}`);
    assert.ok(!(await get(`${I}/vendors?limit=100`)).data.some(v => v.id === vendor.id));
  });

  it("removes an unused salary component", async () => {
    const component = (
      await post(`${HR}/salary-components`, {
        code: `R${tag}`,
        name: `Route allowance ${tag}`,
        kind: "EARNING",
        calculation: "FIXED"
      })
    ).data;
    await ok("DELETE", `${HR}/salary-components/${component.id}`);
    assert.ok(!(await get(`${HR}/salary-components?limit=100`)).data.some(c => c.id === component.id));
  });
});

describe("route success: a staff member's own helpdesk ticket", () => {
  it("raises, replies, attaches a file, opens its link and withdraws", async () => {
    const as = h.tokens.teacher;
    const [category] = (await get(`${MY}/categories`, { as })).data;
    assert.ok(category, "the teacher may raise a ticket in some category");
    const raised = await request("POST", `${MY}/tickets`, {
      as,
      body: {
        categoryId: category.id,
        type: "QUERY",
        priority: "LOW",
        subject: `Projector in room ${tag}`,
        description: "The projector does not turn on."
      }
    });
    assert.equal(raised.status, 201, JSON.stringify(raised.body));
    const ticket = raised.body.data;

    const reply = await request("POST", `${MY}/tickets/${ticket.id}/replies`, { as, body: { body: "Still broken." } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));

    const form = new FormData();
    form.append("file", new Blob([Buffer.from("%PDF-1.4\n%route\n")], { type: "application/pdf" }), "photo.pdf");
    const file = await request("POST", `${MY}/tickets/${ticket.id}/attachments`, { as, form });
    assert.equal(file.status, 201, JSON.stringify(file.body));
    const link = await request("GET", `${MY}/tickets/${ticket.id}/attachments/${file.body.data.id}/download-url`, {
      as
    });
    assert.equal(link.status, 200, JSON.stringify(link.body));
    assert.match(link.body.data.url, /\/files\/signed\//);

    const withdrawn = await request("POST", `${MY}/tickets/${ticket.id}/withdrawal`, {
      as,
      body: { reason: "Fixed by the lab assistant" }
    });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    assert.equal(withdrawn.body.data.status, "CANCELLED");
  });
});

describe("route success: privacy notices", () => {
  it("reads a notice and removes a draft", async () => {
    const N = "/api/v1/privacy/notices";
    const draft = await request("POST", N, { body: { fromTemplate: true } });
    /* 409: a draft is already being written (suite 42); read that one instead */
    const id = draft.status === 201 ? draft.body.data.id : (await get(`${N}?limit=100`)).data[0]?.id;
    assert.ok(id, JSON.stringify(draft.body));
    const read = await ok("GET", `${N}/${id}`);
    assert.ok(read.data.body);
    if (draft.status === 201) {
      await ok("DELETE", `${N}/${id}`);
      assert.equal((await request("GET", `${N}/${id}`)).status, 404);
    }
  });
});
