import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, get, post, patch, person, auditEntry } from "../helpers/harness.js";

const A = "/api/v1/academics";

/* Runs last: promotion closes this year's enrollments */
describe("year end", () => {
  it("promotes one student", async () => {
    const promo = {
      studentId: world.s1.id,
      fromAcademicYearId: world.y1.id,
      toAcademicYearId: world.y2.id,
      toSectionId: world.s2ANext.id,
      /* The year is still running: promoted early, kept until the switch (AUD-061) */
      confirmEarly: true
    };
    const promoted = await post(`${A}/enrollments/promotions`, promo);
    assert.equal(promoted.data.admissionType, "PROMOTED");
    await post(`${A}/enrollments/promotions`, promo, {}, 409);
    await post(`${A}/enrollments/promotions`, { ...promo, toAcademicYearId: world.y1.id }, {}, 400);
    await post(`${A}/enrollments/promotions`, promo, { as: h.tokens.accountant }, 403);
  });

  it("promotes a whole section with repeat and leave overrides", async () => {
    world.s1ANext = (
      await post(
        `${A}/sections`,
        { classId: world.c1.id, sectionName: "A" },
        { headers: { "x-academic-year-id": world.y2.id } }
      )
    ).data;

    const roster = (await get(`${A}/enrollments?sectionId=${world.s1A.id}&limit=100`)).data;
    const active = roster.filter(e => e.status === "ACTIVE" && e.studentId !== world.s1.id);
    const [repeater, leaver, ...rest] = active.map(e => e.studentId);

    const result = await post(`${A}/enrollments/promotions/bulk`, {
      fromSectionId: world.s1A.id,
      toAcademicYearId: world.y2.id,
      toSectionId: world.s2ANext.id,
      overrides: [
        { studentId: repeater, action: "REPEAT", toSectionId: world.s1ANext.id },
        { studentId: leaver, action: "LEAVE" }
      ],
      confirmEarly: true
    });
    world.s1ALeaver = leaver;
    assert.equal(result.data.promoted, rest.length);
    assert.equal(result.data.repeated, 1);
    assert.equal(result.data.left, 1);
    assert.match(result.message, /^Section promoted: /);

    const repeatRoster = await get(`${A}/enrollments?sectionId=${world.s1ANext.id}`, {
      headers: { "x-academic-year-id": world.y2.id }
    });
    assert.deepEqual(
      repeatRoster.data.map(e => [e.studentId, e.admissionType]),
      [[repeater, "REPEAT"]]
    );

    const again = await post(`${A}/enrollments/promotions/bulk`, {
      fromSectionId: world.s1A.id,
      toAcademicYearId: world.y2.id,
      toSectionId: world.s2ANext.id,
      confirmEarly: true
    });
    assert.equal(again.data.promoted, 0, "everyone in the old section is promoted or leaving already");

    await post(
      `${A}/enrollments/promotions/bulk`,
      {
        fromSectionId: world.s1A.id,
        toAcademicYearId: world.y2.id,
        toSectionId: world.s2ANext.id,
        overrides: [{ studentId: repeater, action: "REPEAT" }],
        confirmEarly: true
      },
      {},
      400
    );
  });

  it("switches the current academic year, which closes the enrollments the early promotions kept", async () => {
    const before = (await get(`${A}/enrollments?sectionId=${world.s1A.id}&limit=100`)).data;
    assert.ok(
      before.some(e => e.status === "ACTIVE"),
      "kept in 1-A until the switch"
    );
    await patch(`${A}/academic-years/${world.y2.id}`, { isCurrent: true });
    const after = (
      await get(`${A}/enrollments?sectionId=${world.s1A.id}&limit=100`, {
        headers: { "x-academic-year-id": world.y1.id }
      })
    ).data;
    assert.deepEqual(
      after.filter(e => e.status === "ACTIVE").map(e => e.studentId),
      [],
      "promoted, repeating and leaving students all closed"
    );
    assert.equal(after.find(e => e.studentId === world.s1ALeaver).status, "LEFT");
    assert.equal((await get(`${A}/academic-years/current`)).data.id, world.y2.id);
    const current = await h.pool.query("SELECT count(*) FROM academic_years WHERE is_current AND tenant_id = $1", [
      h.tenant.id
    ]);
    assert.equal(Number(current.rows[0].count), 1);
  });

  it("keeps last year's sections open to their teachers for a month after the switch", async () => {
    /* world.teacher was class teacher of 1-A in 2026-27 */
    const lastYear = { headers: { "x-academic-year-id": world.y1.id } };
    const { rows } = await h.pool.query("SELECT current_until FROM academic_years WHERE id = $1", [world.y1.id]);
    assert.ok(rows[0].current_until, "the switch is recorded");
    const sections = await get(`${A}/sections`, { as: h.tokens.teacher, ...lastYear });
    assert.ok(sections.data.some(s => s.id === world.s1A.id));
    await get(`${A}/sections/${world.s1A.id}`, { as: h.tokens.teacher });
    await get(`${A}/attendance/summary?sectionId=${world.s1A.id}`, { as: h.tokens.teacher });

    /* A month later */
    await h.pool.query("UPDATE academic_years SET current_until = now() - interval '32 days' WHERE id = $1", [
      world.y1.id
    ]);
  });

  it("limits teachers to the current year's sections once the month is over", async () => {
    /* That year is outside their scope now */
    const lastYear = { headers: { "x-academic-year-id": world.y1.id } };
    assert.equal((await get(`${A}/sections`, { as: h.tokens.teacher, ...lastYear })).meta.total, 0);
    assert.equal((await get(`${A}/sections`, { as: h.tokens.teacher })).meta.total, 0);
    await get(`${A}/sections/${world.s1A.id}`, { as: h.tokens.teacher }, 403);
    await get(`${A}/attendance/summary?sectionId=${world.s1A.id}`, { as: h.tokens.teacher }, 403);
    await get(`${A}/enrollments?sectionId=${world.s1A.id}`, { as: h.tokens.teacher, ...lastYear }, 403);
    assert.equal((await get("/api/v1/users/students?limit=100", { as: h.tokens.teacher })).meta.total, 0);
    await get(`/api/v1/users/students/${world.s2.id}`, { as: h.tokens.teacher }, 404);
    assert.deepEqual((await get("/api/v1/me/teaching/sections", { as: h.tokens.teacher })).data, []);

    /* ADMIN and PRINCIPAL keep every year */
    assert.ok((await get(`${A}/sections`, { as: h.tokens.principal, ...lastYear })).meta.total > 0);
    await get(`/api/v1/users/students/${world.s2.id}`, { as: h.tokens.principal });

    /* Class teacher of a section this year: that section and its students again */
    await patch(`${A}/sections/${world.s1ANext.id}`, { classTeacherId: world.teacher.id });
    const repeaters = (await get(`${A}/enrollments?sectionId=${world.s1ANext.id}`)).data.map(e => e.studentId);
    const mine = await get("/api/v1/users/students?limit=100", { as: h.tokens.teacher });
    assert.deepEqual(
      mine.data.map(s => s.id),
      repeaters
    );
    assert.deepEqual(
      (await get(`${A}/sections`, { as: h.tokens.teacher })).data.map(s => s.id),
      [world.s1ANext.id]
    );
  });

  it("recorded every write in the audit trail", async () => {
    /* A throwaway account: the API matrix (after this suite) still signs in as world.accountant,
       and a deactivated account's tokens are refused on every request (AUD-042) */
    const leaver = (await post(`/api/v1/users/staff`, { role: "ACCOUNTANT", user: person("leaver-accountant") })).data;
    await request("DELETE", `/api/v1/users/${leaver.userId}`);
    await auditEntry({ method: "DELETE", path: `/api/v1/users/${leaver.userId}` });
    const { AuditLog } = h.modules;

    const admission = await AuditLog.findOne({ permission: "users.students.admit" }).lean();
    assert.equal(admission.entityId, world.s1.id);
    assert.equal(admission.statusCode, 201);

    const unlink = await AuditLog.findOne({ permission: "users.students.manageParents", method: "DELETE" }).lean();
    assert.equal(unlink.entityId, world.motherId);

    /* Reads are recorded only when marked: exports, download links, sensitive records (AUD-068) */
    assert.equal(await AuditLog.countDocuments({ method: "GET", access: { $exists: false } }), 0);
    assert.ok((await AuditLog.countDocuments({ method: { $ne: "GET" }, access: { $exists: true } })) === 0);
    assert.ok((await AuditLog.countDocuments({ tenantId: h.tenant.id })) > 40);
  });
});

describe("year archiving", () => {
  const inYear = id => ({ headers: { "x-academic-year-id": id } });

  it("archives only finished, non-current years", async () => {
    world.y0 = (
      await post(`${A}/academic-years`, { yearName: "2025-26", startDate: "2025-06-01", endDate: "2026-03-31" })
    ).data;
    world.s1APrev = (await post(`${A}/sections`, { classId: world.c1.id, sectionName: "A" }, inYear(world.y0.id))).data;

    const current = await request("POST", `${A}/academic-years/${world.y2.id}/archival`);
    assert.equal(current.status, 422);
    assert.match(current.body.message, /is the current year/);
    const unfinished = await request("POST", `${A}/academic-years/${world.y1.id}/archival`);
    assert.equal(unfinished.status, 422);
    assert.equal(unfinished.body.message, "2026-27 ends on 31 Mar 2027. Archive it after it has ended.");
    await post(`${A}/academic-years/${world.y0.id}/archival`, {}, { as: h.tokens.principal }, 403);

    const archived = await post(`${A}/academic-years/${world.y0.id}/archival`, {}, {}, 200);
    assert.equal(archived.message, "Academic year 2025-26 archived. Its records are now read-only.");
    assert.ok(archived.data.archivedAt);
    await post(`${A}/academic-years/${world.y0.id}/archival`, {}, {}, 409);
  });

  it("makes every academic record of an archived year read-only", async () => {
    const viaHeader = await request("POST", `${A}/sections`, {
      body: { classId: world.c2.id, sectionName: "A" },
      ...inYear(world.y0.id)
    });
    assert.equal(viaHeader.status, 409);
    assert.equal(viaHeader.body.message, "Academic year 2025-26 is archived and read-only");

    /* Paths without the header are stopped by the database trigger */
    const viaId = await request("PATCH", `${A}/sections/${world.s1APrev.id}`, { body: { capacity: 30 } });
    assert.equal(viaId.status, 409);
    assert.equal(viaId.body.message, "Academic year 2025-26 is archived and read-only");
    assert.equal(viaId.body.error.code, "CONFLICT");
    /* Free periods too, like the year's registers */
    await assert.rejects(
      h.pool.query(
        `INSERT INTO attendance_free_periods (tenant_id, academic_year_id, section_id, date, period_number, reason, marked_by)
         VALUES ($1, $2, $3, '2025-09-04', 1, 'Teacher on leave', $4)`,
        [h.tenant.id, world.y0.id, world.s1APrev.id, h.admin.id]
      ),
      error => error.code === "ZA409" && error.message === "Academic year 2025-26 is archived and read-only"
    );
    /* And admit cards, like the exam's papers */
    await assert.rejects(
      h.pool.query(
        `INSERT INTO admit_cards (tenant_id, academic_year_id, exam_id, student_id, section_id, details)
         VALUES ($1, $2, $3, $4, $5, '{}')`,
        [h.tenant.id, world.y0.id, world.exam.id, world.s1.id, world.s1APrev.id]
      ),
      error => error.code === "ZA409" && error.message === "Academic year 2025-26 is archived and read-only"
    );

    const year = await request("PATCH", `${A}/academic-years/${world.y0.id}`, { body: { description: "x" } });
    assert.equal(year.status, 409);
    assert.match(year.body.message, /Restore it first/);
    const makeCurrent = await request("PATCH", `${A}/academic-years/${world.y0.id}`, { body: { isCurrent: true } });
    assert.equal(makeCurrent.status, 409);
    assert.equal((await get(`${A}/academic-years/current`)).data.id, world.y2.id, "rolled back");

    const sections = await get(`${A}/sections`, inYear(world.y0.id));
    assert.equal(sections.meta.total, 1, "reads still work");
  });

  it("restores an archived year", async () => {
    const restored = await request("DELETE", `${A}/academic-years/${world.y0.id}/archival`);
    assert.equal(restored.status, 200);
    assert.equal(restored.body.message, "Academic year 2025-26 restored and editable again");
    assert.equal(restored.body.data.archivedAt, null);
    await patch(`${A}/sections/${world.s1APrev.id}`, { capacity: 30 });
    await request("DELETE", `${A}/academic-years/${world.y0.id}/archival`).then(r => assert.equal(r.status, 409));
  });
});

describe("operations", () => {
  it("exposes Prometheus metrics by route template, behind a token", async () => {
    assert.equal((await request("GET", "/metrics", { as: null })).status, 404);
    assert.equal(
      (await request("GET", "/metrics", { as: null, headers: { authorization: "Bearer wrong" } })).status,
      404
    );

    /* A request on a route with a parameter (an earlier suite may have made one already) */
    await get(`/api/v1/academics/academic-years/${world.y1.id}`);
    const res = await request("GET", "/metrics", { as: null, headers: { authorization: "Bearer test-metrics-token" } });
    assert.equal(res.status, 200);
    const text = res.buffer.toString();
    assert.match(text, /# TYPE school_http_requests_total counter/);
    assert.match(
      text,
      /school_http_requests_total\{method="POST",route="\/api\/v1\/academics\/sections",status="201"\} \d+/
    );
    assert.match(
      text,
      /school_http_request_duration_seconds_bucket\{method="GET",route="\/api\/v1\/academics\/academic-years\/:academicYearId",le="0\.1"\} \d+/
    );
    assert.match(text, /school_jobs_total\{job="communication\.deliver",outcome="completed"\} \d+/);
    assert.match(text, /school_pg_pool_connections\{state="total"\} \d+/);
    assert.doesNotMatch(text, /route="\/api\/v1\/academics\/sections\/[0-9a-f]{8}-/, "never raw ids");
  });
});

describe("year archiving: year-end must be finished", () => {
  it("refuses to archive a year that still has active students", async () => {
    /* y1 has ended in this scenario only if its end date is past; force it for the check */
    await h.pool.query("UPDATE academic_years SET end_date = '2026-03-31', start_date = '2025-04-01' WHERE id = $1", [
      world.y1.id
    ]);
    const res = await request("POST", `${A}/academic-years/${world.y1.id}/archival`);
    assert.equal(res.status, 422);
    assert.match(
      res.body.message,
      /^\d+ students? (is|are) still active in 2026-27\. Promote them or mark them as left first\.$/
    );
  });
});
