import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, post, patch, del, settleJobs } from "../helpers/harness.js";

/* academics/behaviour-remarks and portal/behaviour: a student's behaviour log book, with the
   school's categories, severity, merit points, follow-ups, staff notes and trends.
   teacher is class teacher of 1-A, teacher2 teaches English there; s1 is in 1-A (mother's
   child), s3 in 2-A (no teacher of ours). Leaves a few remarks for the API matrix. */

const R = "/api/v1/academics/behaviour-remarks";
const C = "/api/v1/academics/behaviour-categories";
const F = "/api/v1/academics/behaviour-follow-ups";
const ME = "/api/v1/me";

const t = {};
const cat = {};
const inYear = (as = h.tokens.admin) => ({ as, headers: { "x-academic-year-id": world.s1A.academicYearId } });
const remark = (studentId, extra = {}) => ({
  studentId,
  occurredOn: "2026-07-15",
  kind: "CONCERN",
  severity: "MODERATE",
  categoryId: cat.PUNCTUALITY.id,
  remark: "Late to class three days this week",
  ...extra
});
const log = (studentId, as) => get(`${ME}/students/${studentId}/behaviour-remarks`, inYear(as));
const ids = rows => rows.map(r => r.id);
/* A few days ago (inside the year, and inside "the last 30 days") */
const daysAgo = n => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const inbox = async as => (await get(`${ME}/notifications?limit=100`, { as })).data;
/* Did they hear about this remark? */
const heard = async (as, remarkId) => (await inbox(as)).some(n => n.data?.remarkId === remarkId);
/* The harness has no put() */
const put = async (url, body) => {
  const res = await request("PUT", url, { body });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};

describe("Behaviour log book", () => {
  it("starts every school with the ten categories, active, in order", async () => {
    const list = (await get(C, { as: h.tokens.teacher })).data;
    assert.equal(list.length, 10);
    assert.deepEqual(
      list.slice(0, 2).map(c => c.label),
      ["Discipline", "Punctuality"]
    );
    for (const c of list) cat[c.key] = c;
    assert.equal(cat.KINDNESS.polarity, "POSITIVE");
    assert.equal(cat.KINDNESS.defaultPoints, 3);
    assert.ok(list.every(c => c.active && c.inUse === 0));
  });

  it("records remarks, checking the date, the values, the severity and the points", async () => {
    const praise = await post(
      R,
      remark(world.s1.id, {
        kind: "APPRECIATION",
        severity: undefined,
        categoryId: cat.KINDNESS.id,
        remark: "Helped a new classmate settle in"
      }),
      inYear()
    );
    assert.equal(praise.message, "Behaviour remark recorded");
    assert.equal(praise.data.sectionId, world.s1A.id);
    assert.equal(praise.data.canEdit, true);
    assert.equal(praise.data.acknowledgedAt, null);
    assert.ok(praise.data.recorder.firstName);
    assert.equal(praise.data.category.label, "Kindness & teamwork");
    /* The category's default points, earned */
    assert.equal(praise.data.points, 3);
    assert.equal(praise.data.severity, null);
    assert.equal(praise.data.staffOnly, false);
    t.praise = praise.data;

    const refused = async (body, status, message) => {
      const res = await request("POST", R, { ...inYear(), body });
      assert.equal(res.status, status, JSON.stringify(res.body));
      if (message) assert.match(res.body.message, message);
    };
    await refused(remark(world.s1.id, { occurredOn: "2099-01-01" }), 422, /cannot be in the future/);
    await refused(remark(world.s1.id, { occurredOn: "2020-01-01" }), 422, /must be within/);
    await refused(remark(world.s1.id, { categoryId: "GOSSIP" }), 400);
    await refused(remark(world.s1.id, { categoryId: world.s1.id }), 422, /does not refer to a behaviour category/);
    await refused(remark(world.s1.id, { remark: "  " }), 400);
    /* Severity: concerns and incidents only, and then required */
    await refused(remark(world.s1.id, { severity: undefined }), 422, /Give the severity/);
    await refused(remark(world.s1.id, { severity: "SEVERE" }), 400);
    await refused(remark(world.s1.id, { kind: "APPRECIATION", severity: "LOW" }), 422, /Only a concern or an incident/);
    /* Points: earned for appreciation, lost for a concern, none on a note, within ±50 */
    await refused(remark(world.s1.id, { points: 2 }), 422, /loses points/);
    await refused(remark(world.s1.id, { kind: "APPRECIATION", severity: null, points: -2 }), 422, /earns points/);
    await refused(remark(world.s1.id, { kind: "NOTE", severity: null, points: 1 }), 422, /no points/);
    await refused(remark(world.s1.id, { points: -51 }), 400);
    /* A praise-only category can't record a concern */
    await refused(remark(world.s1.id, { categoryId: cat.KINDNESS.id }), 422, /is for appreciation/);
  });

  it("lets any teacher record, even outside their sections; families can't", async () => {
    t.concern = (
      await post(R, remark(world.s1.id, { actionTaken: "Spoke to the student" }), inYear(h.tokens.teacher))
    ).data;
    assert.equal(t.concern.actionTaken, "Spoke to the student");
    assert.equal(t.concern.points, -1);
    assert.equal(t.concern.severity, "MODERATE");
    /* A duty teacher writing about a student of a section they don't teach */
    t.dutyNote = (
      await post(
        R,
        remark(world.s3.id, {
          kind: "NOTE",
          severity: null,
          categoryId: cat.SAFETY.id,
          remark: "Running on the stairs"
        }),
        inYear(h.tokens.teacher2)
      )
    ).data;
    assert.equal(t.dutyNote.sectionId, world.s2A.id);
    assert.equal(t.dutyNote.points, 0);
    assert.equal((await request("POST", R, { ...inYear(h.tokens.mother), body: remark(world.s1.id) })).status, 403);
    assert.equal((await request("POST", R, { ...inYear(h.tokens.student1), body: remark(world.s1.id) })).status, 403);
  });

  it("shows teachers their sections' remarks and their own", async () => {
    const byClassTeacher = (await get(R, inYear(h.tokens.teacher))).data;
    assert.ok(ids(byClassTeacher).includes(t.praise.id) && ids(byClassTeacher).includes(t.concern.id));
    assert.ok(!ids(byClassTeacher).includes(t.dutyNote.id));
    /* The admin's remark is readable but not the teacher's to change */
    assert.equal(byClassTeacher.find(r => r.id === t.praise.id).canEdit, false);
    assert.equal(byClassTeacher.find(r => r.id === t.concern.id).canEdit, true);

    const byDutyTeacher = (await get(R, inYear(h.tokens.teacher2))).data;
    assert.ok(ids(byDutyTeacher).includes(t.dutyNote.id) && ids(byDutyTeacher).includes(t.concern.id));
    await get(`${R}/${t.dutyNote.id}`, { as: h.tokens.teacher }, 404);

    const filtered = (await get(`${R}?studentId=${world.s1.id}&kind=APPRECIATION`, inYear())).data;
    assert.deepEqual(ids(filtered), [t.praise.id]);
    assert.deepEqual(ids((await get(`${R}?studentId=${world.s1.id}&severity=MODERATE`, inYear())).data), [
      t.concern.id
    ]);
    assert.deepEqual(ids((await get(`${R}?categoryId=${cat.KINDNESS.id}`, inYear())).data), [t.praise.id]);
    /* Newest first */
    const all = (await get(`${R}?studentId=${world.s1.id}`, inYear())).data;
    assert.equal(all.length, 2);
    assert.equal(all[0].openFollowUps, 0);
  });

  it("lets only the author, the principal or an admin change a remark", async () => {
    const other = await request("PATCH", `${R}/${t.concern.id}`, {
      ...inYear(h.tokens.teacher2),
      body: { remark: "x" }
    });
    assert.equal(other.status, 403);
    assert.match(other.body.message, /Only the teacher who wrote this remark/);
    const own = await patch(
      `${R}/${t.concern.id}`,
      { remark: "Late to class twice this week", actionTaken: "" },
      inYear(h.tokens.teacher)
    );
    assert.equal(own.data.remark, "Late to class twice this week");
    assert.equal(own.data.actionTaken, null);
    /* A new category resets the points to its default */
    const recategorised = await patch(
      `${R}/${t.dutyNote.id}`,
      { categoryId: cat.DISCIPLINE.id },
      inYear(h.tokens.principal)
    );
    assert.equal(recategorised.data.category.label, "Discipline");
    assert.equal(recategorised.data.points, 0);
    /* Points given on a change are checked against the kind */
    const bad = await request("PATCH", `${R}/${t.concern.id}`, { ...inYear(h.tokens.teacher), body: { points: 5 } });
    assert.equal(bad.status, 422);
    const severity = await request("PATCH", `${R}/${t.concern.id}`, {
      ...inYear(h.tokens.teacher),
      body: { severity: null }
    });
    assert.equal(severity.status, 422);
  });

  it("lets management edit the categories; a used one is deactivated, not removed", async () => {
    const teacherAdd = await request("POST", C, { as: h.tokens.teacher, body: { label: "Sports" } });
    assert.equal(teacherAdd.status, 403);
    const added = await post(
      C,
      { label: "  Helping   at events ", polarity: "POSITIVE", defaultPoints: 4 },
      { as: h.tokens.principal }
    );
    assert.equal(added.message, "Behaviour category added");
    assert.equal(added.data.label, "Helping at events");
    assert.equal(added.data.sortOrder, 110);
    t.helping = added.data;
    const same = await request("POST", C, { body: { label: "helping AT events" } });
    assert.equal(same.status, 409);
    assert.match(same.body.message, /already exists/);
    assert.equal((await request("POST", C, { body: { label: "Too many", defaultPoints: 51 } })).status, 400);

    const renamed = await patch(`${C}/${t.helping.id}`, {
      label: "Helping at school events",
      description: "Volunteering"
    });
    assert.equal(renamed.data.label, "Helping at school events");
    assert.equal((await request("PATCH", `${C}/${t.helping.id}`, { body: { label: "Discipline" } })).status, 409);

    /* The new category first */
    const order = (await get(C)).data.map(c => c.id);
    const reordered = await put(`${C}/order`, {
      categoryIds: [t.helping.id, ...order.filter(id => id !== t.helping.id)]
    });
    assert.equal(reordered.data[0].id, t.helping.id);
    assert.equal(
      (await request("PUT", `${C}/order`, { body: { categoryIds: [t.helping.id, t.helping.id] } })).status,
      400
    );

    /* In use by the praise: can't be removed, can be deactivated */
    const removeUsed = await request("DELETE", `${C}/${cat.KINDNESS.id}`);
    assert.equal(removeUsed.status, 409);
    assert.match(removeUsed.body.message, /used by 1 entry; deactivate it instead/);
    const off = await patch(`${C}/${cat.KINDNESS.id}`, { active: false });
    assert.equal(off.message, "Behaviour category deactivated; entries that use it keep it");
    assert.equal(off.data.active, false);
    assert.equal(off.data.inUse, 1);
    assert.ok(!ids((await get(C, { as: h.tokens.teacher })).data).includes(cat.KINDNESS.id));
    assert.ok(ids((await get(`${C}?includeInactive=true`)).data).includes(cat.KINDNESS.id));
    const unused = await request("POST", R, {
      ...inYear(),
      body: remark(world.s1.id, { kind: "APPRECIATION", severity: null, categoryId: cat.KINDNESS.id })
    });
    assert.equal(unused.status, 422);
    assert.match(unused.body.message, /no longer in use/);
    /* Old entries keep it */
    assert.equal((await get(`${R}/${t.praise.id}`)).data.category.label, "Kindness & teamwork");
    assert.equal((await patch(`${C}/${cat.KINDNESS.id}`, { active: true })).data.active, true);

    /* Unused: removed for good */
    const scratch = (await post(C, { label: "Scratch" })).data;
    assert.equal((await del(`${C}/${scratch.id}`)).message, "Behaviour category removed");
    assert.ok(!ids((await get(`${C}?includeInactive=true`)).data).includes(scratch.id));
    assert.equal((await request("DELETE", `${C}/${scratch.id}`)).status, 404);
  });

  it("summarises a student's year with merit points", async () => {
    const summary = (await get(`${R}/students/${world.s1.id}/summary`, inYear())).data;
    assert.deepEqual(summary.counts, { APPRECIATION: 1, NOTE: 0, CONCERN: 1, INCIDENT: 0 });
    assert.equal(summary.total, 2);
    assert.equal(summary.unacknowledged, 2);
    assert.equal(summary.lastOn, "2026-07-15");
    assert.deepEqual(summary.points, { net: 2, earned: 3, lost: 1 });
    /* A teacher counts only what they may read */
    const s3 = (await get(`${R}/students/${world.s3.id}/summary`, inYear(h.tokens.teacher))).data;
    assert.equal(s3.total, 0);
  });

  it("tells the student and the parents", async () => {
    await settleJobs();
    const mine = await inbox(h.tokens.mother);
    assert.ok(mine.some(n => n.title.startsWith("Appreciation for ")));
    assert.ok(mine.some(n => /^Concern recorded for /.test(n.title)));
  });

  it("keeps staff-only entries from the family everywhere, and tells the principal of serious ones", async () => {
    const portalBefore = (await get(`${ME}/students/${world.s1.id}/behaviour-remarks/summary`, inYear(h.tokens.mother)))
      .data;
    t.secret = (
      await post(
        R,
        remark(world.s1.id, {
          occurredOn: daysAgo(3),
          severity: "HIGH",
          staffOnly: true,
          categoryId: cat.DISCIPLINE.id,
          remark: "Suspected of taking a classmate's phone; checking first"
        }),
        inYear(h.tokens.teacher)
      )
    ).data;
    assert.equal(t.secret.staffOnly, true);
    assert.equal(t.secret.points, -2);
    await settleJobs();
    /* No notice to the family; the principal hears (the class teacher wrote it) */
    assert.equal(await heard(h.tokens.mother, t.secret.id), false);
    assert.equal(await heard(h.tokens.student1, t.secret.id), false);
    assert.ok(
      (await inbox(h.tokens.principal)).some(n => n.data?.remarkId === t.secret.id && /^High concern: /.test(n.title))
    );
    assert.equal(await heard(h.tokens.teacher, t.secret.id), false);

    /* Staff see it, and can filter for it; it never waits for a parent */
    assert.ok(ids((await get(R, inYear(h.tokens.teacher2))).data).includes(t.secret.id));
    assert.deepEqual(ids((await get(`${R}?staffOnly=true`, inYear())).data), [t.secret.id]);
    assert.ok(!ids((await get(`${R}?unacknowledged=true`, inYear())).data).includes(t.secret.id));
    assert.equal((await get(`${R}/students/${world.s1.id}/summary`, inYear())).data.unacknowledged, 2);

    /* The portal: not in the log, the summary, the trends, nor acknowledgeable */
    for (const as of [h.tokens.mother, h.tokens.student1]) {
      const rows = (await log(world.s1.id, as)).data;
      assert.ok(!ids(rows).includes(t.secret.id));
      assert.ok(!JSON.stringify(rows).includes("classmate's phone"));
      assert.ok(
        !ids((await get(`${ME}/students/${world.s1.id}/behaviour-remarks?severity=HIGH`, inYear(as))).data).length
      );
    }
    const portalAfter = (await get(`${ME}/students/${world.s1.id}/behaviour-remarks/summary`, inYear(h.tokens.mother)))
      .data;
    assert.deepEqual(portalAfter, portalBefore);
    const trends = (await get(`${ME}/students/${world.s1.id}/behaviour-remarks/trends`, inYear(h.tokens.mother))).data;
    assert.equal(trends.totals.total, 2);
    assert.equal(trends.bySeverity.HIGH, 0);
    assert.equal(
      (
        await request("POST", `${ME}/students/${world.s1.id}/behaviour-remarks/${t.secret.id}/acknowledgement`, {
          as: h.tokens.mother
        })
      ).status,
      404
    );

    /* A critical incident by the admin: the principal and the class teacher hear */
    t.incident = (
      await post(
        R,
        remark(world.s1.id, {
          kind: "INCIDENT",
          severity: "CRITICAL",
          occurredOn: daysAgo(2),
          categoryId: cat.SAFETY.id,
          remark: "Pushed a classmate down the stairs"
        }),
        inYear()
      )
    ).data;
    assert.equal(t.incident.points, -3);
    await settleJobs();
    for (const as of [h.tokens.principal, h.tokens.teacher])
      assert.ok(
        (await inbox(as)).some(n => n.data?.remarkId === t.incident.id && /^Critical serious incident: /.test(n.title))
      );
    assert.ok((await inbox(h.tokens.mother)).some(n => /^Serious incident recorded for /.test(n.title)));
  });

  it("keeps a staff-only notes thread on each entry", async () => {
    const note = await post(
      `${R}/${t.concern.id}/notes`,
      { body: "Mother says the bus is often late" },
      inYear(h.tokens.teacher)
    );
    assert.equal(note.message, "Staff note added");
    assert.ok(note.data.writer.firstName);
    t.note = note.data;
    await post(`${R}/${t.concern.id}/notes`, { body: "Checked with transport: true" }, inYear(h.tokens.teacher2));
    const detail = (await get(`${R}/${t.concern.id}`, { as: h.tokens.teacher2 })).data;
    assert.deepEqual(
      detail.notes.map(n => n.body),
      ["Mother says the bus is often late", "Checked with transport: true"]
    );
    assert.deepEqual(
      detail.notes.map(n => n.canRemove),
      [false, true]
    );
    /* Never to the family */
    for (const as of [h.tokens.mother, h.tokens.student1])
      assert.ok(!JSON.stringify((await log(world.s1.id, as)).data).includes("bus is often late"));
    assert.equal(
      (await request("POST", `${R}/${t.concern.id}/notes`, { ...inYear(h.tokens.mother), body: { body: "hi" } }))
        .status,
      403
    );
    const foreign = await request("DELETE", `${R}/${t.concern.id}/notes/${t.note.id}`, inYear(h.tokens.teacher2));
    assert.equal(foreign.status, 403);
    assert.equal(
      (await del(`${R}/${t.concern.id}/notes/${t.note.id}`, inYear(h.tokens.teacher))).message,
      "Staff note removed"
    );
    assert.equal((await get(`${R}/${t.concern.id}`)).data.notes.length, 1);
  });

  it("tracks follow-ups: assigned, due, done with an outcome; the family sees only what is shared", async () => {
    const call = await post(
      `${R}/${t.concern.id}/follow-ups`,
      {
        actionType: "Parent call",
        note: "Ask about the bus",
        assignedTo: world.teacher.userId,
        dueDate: "2026-10-01",
        sharedWithFamily: true
      },
      inYear()
    );
    assert.equal(call.message, "Follow-up added");
    assert.equal(call.data.status, "OPEN");
    assert.equal(call.data.overdue, true);
    assert.equal(call.data.assignee.id, world.teacher.userId);
    t.call = call.data;
    t.detention = (
      await post(`${R}/${t.concern.id}/follow-ups`, { actionType: "Detention" }, inYear(h.tokens.teacher))
    ).data;
    assert.equal(t.detention.assignedTo, world.teacher.userId);
    assert.equal(t.detention.sharedWithFamily, false);

    const refused = async (path, body, status, message, as = h.tokens.admin) => {
      const res = await request("POST", path, { ...inYear(as), body });
      assert.equal(res.status, status, JSON.stringify(res.body));
      if (message) assert.match(res.body.message, message);
    };
    await refused(
      `${R}/${t.secret.id}/follow-ups`,
      { actionType: "Counselling", sharedWithFamily: true },
      422,
      /staff-only/
    );
    await refused(
      `${R}/${t.concern.id}/follow-ups`,
      { actionType: "Counselling", assignedTo: world.s1.userId },
      422,
      /member of staff/
    );
    await refused(`${R}/${t.concern.id}/follow-ups`, { actionType: "" }, 400);
    await refused(`${R}/${t.dutyNote.id}/follow-ups`, { actionType: "Counselling" }, 404, undefined, h.tokens.teacher);

    /* The assignee hears; their list puts open and overdue first */
    await settleJobs();
    assert.ok(
      (await inbox(h.tokens.teacher)).some(
        n => n.data?.followUpId === t.call.id && n.title.startsWith("Follow-up for you: Parent call")
      )
    );
    /* Not for a follow-up they set themselves */
    assert.ok(!(await inbox(h.tokens.teacher)).some(n => n.data?.followUpId === t.detention.id));
    const mine = (await get(`${F}?mine=true`, inYear(h.tokens.teacher))).data;
    assert.deepEqual(ids(mine), [t.call.id, t.detention.id]);
    assert.equal(mine[0].remark.category.label, "Punctuality");
    assert.deepEqual(ids((await get(`${F}?overdue=true`, inYear())).data), [t.call.id]);
    assert.equal(
      (await get(`${R}?studentId=${world.s1.id}&kind=CONCERN`, inYear())).data.find(r => r.id === t.concern.id)
        .openFollowUps,
      2
    );
    /* teacher2 reads them (their section) but may not change them */
    assert.ok(ids((await get(F, inYear(h.tokens.teacher2))).data).includes(t.call.id));
    const other = await request("PATCH", `${F}/${t.call.id}`, {
      ...inYear(h.tokens.teacher2),
      body: { status: "DONE" }
    });
    assert.equal(other.status, 403);

    const done = await patch(
      `${F}/${t.call.id}`,
      { status: "DONE", outcome: "Mother will drop him at school herself" },
      inYear(h.tokens.teacher)
    );
    assert.equal(done.message, "Follow-up marked done");
    assert.ok(done.data.completedAt);
    assert.equal(done.data.completer.id, world.teacher.userId);
    assert.equal(done.data.overdue, false);
    const cancelled = await patch(`${F}/${t.detention.id}`, { status: "CANCELLED" }, inYear(h.tokens.teacher));
    assert.equal(cancelled.message, "Follow-up cancelled");
    const reopened = await patch(`${F}/${t.detention.id}`, { status: "OPEN" }, inYear());
    assert.equal(reopened.message, "Follow-up reopened");
    assert.equal(reopened.data.completedAt, null);

    /* The family: the shared one, its action, due date and status; never the note or the outcome */
    for (const as of [h.tokens.mother, h.tokens.student1]) {
      const rows = (await log(world.s1.id, as)).data;
      const concern = rows.find(r => r.id === t.concern.id);
      assert.deepEqual(concern.followUps, [
        {
          id: t.call.id,
          actionType: "Parent call",
          dueDate: "2026-10-01",
          status: "DONE",
          completedAt: done.data.completedAt
        }
      ]);
      const text = JSON.stringify(rows);
      assert.ok(
        !text.includes("drop him at school") && !text.includes("Ask about the bus") && !text.includes("Detention")
      );
    }
    /* Management sees every follow-up, with the outcome */
    const detail = (await get(`${R}/${t.concern.id}`)).data;
    assert.equal(detail.followUps.find(f => f.id === t.call.id).outcome, "Mother will drop him at school herself");
    const assignees = (await get(`${F}/assignees`, { as: h.tokens.teacher })).data;
    assert.ok(
      assignees.some(a => a.id === world.teacher.userId) &&
        assignees.every(a => !["STUDENT", "PARENT"].includes(a.role))
    );
  });

  it("shows trends by month, category and severity, with students to watch", async () => {
    const trends = (await get(`${R}/trends?sectionId=${world.s1A.id}`, inYear())).data;
    assert.equal(trends.scope, "SECTION");
    assert.equal(trends.from, "2026-06-01");
    assert.equal(trends.to, "2027-03-31");
    assert.equal(trends.monthly.length, 10);
    const july = trends.monthly.find(m => m.month === "2026-07");
    assert.deepEqual(july.counts, { APPRECIATION: 1, NOTE: 0, CONCERN: 1, INCIDENT: 0 });
    assert.equal(july.net, 2);
    assert.equal(trends.totals.total, 4);
    assert.deepEqual(trends.totals.points, { net: -3, earned: 3, lost: 6 });
    assert.deepEqual(trends.bySeverity, { LOW: 0, MODERATE: 1, HIGH: 1, CRITICAL: 1 });
    assert.ok(trends.byCategory.some(c => c.label === "Kindness & teamwork" && c.appreciations === 1 && c.net === 3));
    const watched = trends.studentsToWatch.students.find(s => s.studentId === world.s1.id);
    assert.equal(watched.recent, 2);
    assert.equal(watched.previous, 0);
    assert.equal(watched.change, 2);
    assert.ok(watched.name && watched.sectionName);

    /* A range, a student, a class; the school */
    const august = (await get(`${R}/trends?from=2026-08-01&to=2026-08-31`, inYear())).data;
    assert.equal(august.monthly.length, 1);
    assert.equal(august.totals.total, 0);
    const student = (await get(`${R}/trends?studentId=${world.s3.id}`, inYear())).data;
    assert.equal(student.scope, "STUDENT");
    assert.equal(student.studentsToWatch, null);
    assert.equal(student.totals.counts.NOTE, 1);
    assert.equal((await get(`${R}/trends?classId=${world.c1.id}`, inYear())).data.totals.total, 4);
    assert.equal((await get(`${R}/trends`, inYear())).data.totals.total, 5);
    assert.equal(
      (await request("GET", `${R}/trends?classId=${world.c1.id}&sectionId=${world.s1A.id}`, inYear())).status,
      400
    );
    assert.equal((await request("GET", `${R}/trends?from=2030-01-01`, inYear())).status, 422);

    /* Teachers count only what they may read */
    const byTeacher = (await get(`${R}/trends`, inYear(h.tokens.teacher))).data;
    assert.equal(byTeacher.totals.total, 4);
    assert.equal((await get(`${R}/trends?studentId=${world.s3.id}`, inYear(h.tokens.teacher))).data.totals.total, 0);
    assert.equal((await request("GET", `${R}/trends`, inYear(h.tokens.mother))).status, 403);

    /* The family's version: no staff-only entry */
    const family = (await get(`${ME}/students/${world.s1.id}/behaviour-remarks/trends`, inYear(h.tokens.student1)))
      .data;
    assert.equal(family.totals.total, 3);
    assert.deepEqual(family.totals.points, { net: -1, earned: 3, lost: 4 });
    assert.equal(family.studentsToWatch, undefined);
  });

  it("ranks a section's students by net merit points", async () => {
    const board = (await get(`${R}/leaderboard?sectionId=${world.s1A.id}`, inYear())).data;
    assert.equal(board.scope, "SECTION");
    const s1 = board.students.find(s => s.studentId === world.s1.id);
    assert.equal(s1.net, -3);
    assert.equal(s1.concerns, 2);
    assert.equal(s1.incidents, 1);
    assert.ok(board.students.every((s, i, all) => i === 0 || all[i - 1].net >= s.net));
    assert.equal(board.students[0].rank, 1);
    assert.ok((await get(`${R}/leaderboard?classId=${world.c1.id}`, inYear(h.tokens.teacher))).data.students.length);
    assert.equal(
      (await request("GET", `${R}/leaderboard?sectionId=${world.s2A.id}`, inYear(h.tokens.teacher))).status,
      403
    );
    assert.equal((await request("GET", `${R}/leaderboard`, inYear())).status, 400);
  });

  it("shows the log book to the student and the parent; the parent acknowledges", async () => {
    const own = await log(world.s1.id, h.tokens.student1);
    assert.equal(own.data.length, 3);
    assert.equal(
      (await request("GET", `${ME}/students/${world.s3.id}/behaviour-remarks`, inYear(h.tokens.mother))).status,
      404
    );

    const ack = (id, as = h.tokens.mother) =>
      request("POST", `${ME}/students/${world.s1.id}/behaviour-remarks/${id}/acknowledgement`, { as });
    assert.equal((await ack(t.concern.id, h.tokens.student1)).status, 403);
    const first = await ack(t.concern.id);
    assert.equal(first.status, 200);
    assert.equal(first.body.message, "Remark acknowledged; thank you");
    assert.ok(first.body.data.acknowledgedAt);
    assert.ok(first.body.data.acknowledger.firstName);
    const again = await ack(t.concern.id);
    assert.equal(again.body.message, "This remark was already acknowledged");
    assert.equal(again.body.data.acknowledgedAt, first.body.data.acknowledgedAt);
    /* Another child's remark through this child's path */
    assert.equal(
      (
        await request("POST", `${ME}/students/${world.s1.id}/behaviour-remarks/${t.dutyNote.id}/acknowledgement`, {
          as: h.tokens.mother
        })
      ).status,
      404
    );

    const waiting = (
      await get(`${ME}/students/${world.s1.id}/behaviour-remarks?unacknowledged=true`, inYear(h.tokens.mother))
    ).data;
    assert.deepEqual(ids(waiting), [t.incident.id, t.praise.id]);
    const summary = (await get(`${ME}/students/${world.s1.id}/behaviour-remarks/summary`, inYear(h.tokens.mother)))
      .data;
    assert.equal(summary.unacknowledged, 2);
    assert.deepEqual(summary.points, { net: -1, earned: 3, lost: 4 });
  });

  it("asks for a new acknowledgement after an edit, tells the family when an entry stops being staff-only, and removes remarks", async () => {
    const edited = await patch(`${R}/${t.concern.id}`, { kind: "INCIDENT" }, inYear(h.tokens.teacher));
    assert.equal(edited.data.acknowledgedAt, null);
    assert.equal(edited.data.severity, "MODERATE");
    assert.match(edited.message, /acknowledge it again/);
    /* To appreciation: no severity, points earned */
    const praised = await patch(
      `${R}/${t.dutyNote.id}`,
      { kind: "APPRECIATION", points: 2 },
      inYear(h.tokens.teacher2)
    );
    assert.equal(praised.data.severity, null);
    assert.equal(praised.data.points, 2);

    await patch(`${R}/${t.secret.id}`, { staffOnly: false }, inYear(h.tokens.teacher));
    await settleJobs();
    assert.equal(await heard(h.tokens.mother, t.secret.id), true);
    assert.ok(ids((await log(world.s1.id, h.tokens.mother)).data).includes(t.secret.id));

    await request("DELETE", `${R}/${t.dutyNote.id}`, inYear(h.tokens.teacher)).then(res =>
      assert.equal(res.status, 404)
    );
    await del(`${R}/${t.dutyNote.id}`, inYear(h.tokens.teacher2));
    await get(`${R}/${t.dutyNote.id}`, {}, 404);
    /* Its follow-ups and notes go with it */
    await del(`${R}/${t.concern.id}`, inYear(h.tokens.teacher));
    assert.deepEqual((await get(`${F}?remarkId=${t.concern.id}&status=OPEN`, inYear())).data, []);
    assert.ok(!ids((await get(F, inYear())).data).includes(t.call.id));
  });
});
