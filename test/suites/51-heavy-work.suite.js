import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { h, world, request, get, post, person, settleJobs } from "../helpers/harness.js";
/* Heavy work (AUD-007, AUD-020, AUD-021): timetable solves run in worker threads and leave
   the API answering; school-wide attendance, eligibility and result pages take a fixed
   number of queries however many sections there are, with the same figures as the
   per-section summary; bulk invoice generation runs as a resumable background job.

   The fixtures live in 2024-25, a past year no other suite uses: Class 1 has two sections
   and Class 2 ten, four students each, with registers of every kind on every day. */

/* Source modules read the configuration when loaded: after the harness has set it */
const m = {};
const load = async () => {
  if (m.loaded) return;
  const src = path => import(new URL(`../../src/${path}`, import.meta.url));
  Object.assign(
    m,
    await src("common/observability/requestStats.js"),
    await src("common/workers/workerPool.js"),
    await src("modules/academics/scheduling/services/solverRunner.service.js"),
    await src("modules/academics/scheduling/solvers/examTimetable.solver.js"),
    await src("modules/academics/attendance/services/attendance.service.js"),
    await src("modules/academics/attendance/services/lowAttendance.service.js"),
    await src("modules/academics/academic-years/services/academicYear.service.js"),
    await src("modules/academics/exam-eligibility/services/examEligibility.service.js"),
    await src("modules/academics/report-cards/services/reportCard.service.js"),
    await src("modules/academics/assessment-schemes/services/schemeResult.service.js"),
    await src("modules/finance/invoices/services/invoiceIssuing.service.js"),
    { loaded: true }
  );
};

const A = "/api/v1/academics";
const F = "/api/v1/finance";
const S = `${A}/scheduling`;
const t = {};
const ctx = () => ({ tenantId: h.tenant.id, userId: h.admin.id, role: "ADMIN" });
const inY = () => ({ headers: { "x-academic-year-id": t.year.id } });

/* fn() in the test school -> { result, queries (Postgres statements), ms } */
const measure = async fn => {
  const stats = m.newRequestStats();
  const started = performance.now();
  const result = await m.trackRequest(stats, () => h.inSchool(fn));
  return { result, queries: stats.postgres.queries, ms: Math.round(performance.now() - started) };
};

/* A class timetable big enough to keep a solver busy for its whole time limit */
const heavyClassInput = (timeLimitMs, seed = 3) => {
  const periods = Array.from({ length: 9 }, (_, i) => ({
    id: `p${i + 1}`,
    periodNumber: i + 1,
    name: `P${i + 1}`,
    isBreak: i === 4
  }));
  const lessons = [];
  let n = 0;
  for (let s = 0; s < 60; s++) {
    for (const [subjectId, perWeek] of [
      ["M", 7],
      ["E", 6],
      ["S", 6],
      ["SO", 5],
      ["H", 5],
      ["C", 4],
      ["P", 3],
      ["A", 2],
      ["MU", 2]
    ]) {
      lessons.push({
        sectionId: `S${s}`,
        subjectId,
        teacherId: `T${Math.floor(n++ / 4)}`,
        perWeek,
        doubles: 0,
        maxPerDay: 2
      });
    }
  }
  return {
    days: [1, 2, 3, 4, 5, 6],
    periods,
    lessons,
    fixed: [],
    blocked: [],
    defaults: { teacherMaxPerDay: 6, teacherMaxConsecutive: 4 },
    seed,
    attempts: 40,
    improveIterations: 10_000_000,
    timeLimitMs
  };
};

describe("heavy work: timetable solves off the event loop (AUD-007)", () => {
  before(load);
  it("keeps answering other requests while a solve runs", async () => {
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    let solving = true;
    const started = Date.now();
    const solve = m.solverRunner.solve("CLASS", heavyClassInput(2500)).finally(() => {
      solving = false;
    });
    const latencies = [];
    let apiAnswered = 0;
    while (solving) {
      const before = performance.now();
      const health = await request("GET", "/health", { as: null });
      assert.equal(health.status, 200);
      if (latencies.length % 5 === 0) {
        assert.equal((await request("GET", `${A}/classes`)).status, 200);
        apiAnswered++;
      }
      latencies.push(performance.now() - before);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    delay.disable();
    const result = await solve;
    const elapsed = Date.now() - started;

    assert.ok(elapsed >= 2000, `the solve kept a thread busy for its time limit (${elapsed} ms)`);
    assert.ok(result.score.placedPeriods > 0, "and returned the best timetable it found");
    assert.ok(latencies.length >= 20, `requests kept being answered meanwhile (${latencies.length})`);
    assert.ok(apiAnswered >= 4);
    const slowest = Math.max(...latencies);
    assert.ok(slowest < 1000, `no request waited for the solve (slowest ${Math.round(slowest)} ms)`);
    assert.ok(delay.max / 1e6 < 1000, `the event loop never stalled (${Math.round(delay.max / 1e6)} ms)`);
    assert.deepEqual(m.solverRunner.stats().running, 0);
  });

  it("cancels a solve whose caller gives up", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const started = Date.now();
    await assert.rejects(
      m.solverRunner.solve("CLASS", heavyClassInput(10_000), { signal: controller.signal }),
      error => {
        assert.equal(error.status, 503);
        assert.equal(error.reason, "cancelled");
        assert.equal(error.message, "Timetable generation was cancelled.");
        return true;
      }
    );
    assert.ok(Date.now() - started < 2000, "the thread was stopped at once");
    assert.equal(m.solverRunner.stats().running, 0);
  });

  it("terminates a task that runs over its time, and refuses work beyond the queue", async () => {
    const pool = m.createWorkerPool({
      name: "test-heavy",
      file: new URL("../../src/modules/academics/scheduling/solvers/solver.worker.js", import.meta.url),
      size: 1,
      maxQueue: 0
    });
    const started = Date.now();
    const running = pool.run({ kind: "CLASS", input: heavyClassInput(30_000) }, { timeoutMs: 300 });
    await assert.rejects(pool.run({ kind: "CLASS", input: heavyClassInput(100) }), error => {
      assert.equal(error.status, 503);
      assert.equal(error.reason, "busy");
      return true;
    });
    await assert.rejects(running, error => {
      assert.equal(error.status, 503);
      assert.equal(error.reason, "timeout");
      return true;
    });
    assert.ok(Date.now() - started < 3000, "stopped at its time, not the solver's");
    assert.deepEqual(pool.stats(), { running: 0, waiting: 0, size: 1, maxQueue: 0 });

    /* A worker that throws rejects its task */
    await assert.rejects(pool.run({ kind: "NOPE", input: {} }), /Unknown solver "NOPE"/);
    await pool.stop();
    await assert.rejects(pool.run({ kind: "CLASS", input: {} }), error => error.reason === "stopped");
  });

  it("lets a school generate one timetable at a time", async () => {
    let release;
    const holding = m.solverRunner.exclusive(h.tenant.id, () => new Promise(resolve => (release = resolve)));
    const second = await request("POST", `${S}/class-timetable/runs`, { body: { seed: 1 } });
    assert.equal(second.status, 409);
    assert.equal(
      second.body.message,
      "A timetable is already being generated for this school. Wait for it to finish, then generate again."
    );
    /* Another school is not held up */
    await assert.rejects(
      m.solverRunner.exclusive(h.tenant.id, async () => {}),
      error => error.status === 409
    );
    await m.solverRunner.exclusive(h.otherTenant.id, async () => {});
    release();
    await holding;
    await m.solverRunner.exclusive(h.tenant.id, async () => {});
  });

  it("stops the exam solver at its time limit with the best timetable so far", () => {
    const dates = Array.from({ length: 24 }, (_, i) => `2026-11-${String(i + 2).padStart(2, "0")}`);
    const papers = [];
    for (let s = 0; s < 80; s++) {
      for (let k = 0; k < 9; k++) {
        papers.push({ id: `P${s}-${k}`, sectionId: `S${s}`, classId: `C${s % 8}`, subjectId: `SUB${k}` });
      }
    }
    const started = Date.now();
    const result = m.solveExamTimetable({
      dates,
      sessions: [
        { name: "Morning", startTime: "09:30", endTime: "12:30" },
        { name: "Afternoon", startTime: "13:30", endTime: "16:30" }
      ],
      papers,
      busy: [],
      rules: { align: "NONE" },
      seed: 7,
      attempts: 1000,
      improveIterations: 1_000_000_000,
      timeLimitMs: 300
    });
    const elapsed = Date.now() - started;
    assert.equal(result.stats.timedOut, true);
    assert.ok(elapsed < 2000, `stopped near its limit (${elapsed} ms)`);
    assert.ok(result.score.placedPapers > 0);
  });
});

describe("heavy work: school-wide pages in a fixed number of queries (AUD-020)", () => {
  before(async () => {
    await load();
    t.year = (await post(`${A}/academic-years`, { startDate: "2024-06-01", endDate: "2025-03-31" })).data;
    const sections = (
      await post(
        `${A}/sections/bulk`,
        {
          sections: [
            ...["A", "B"].map(sectionName => ({ classId: world.c1.id, sectionName })),
            ..."ABCDEFGHIJ".split("").map(sectionName => ({ classId: world.c2.id, sectionName }))
          ]
        },
        inY()
      )
    ).data;
    t.sections = sections;
    t.c1Sections = sections.filter(s => s.classId === world.c1.id);
    t.c2Sections = sections.filter(s => s.classId === world.c2.id);
    t.students = [];
    let n = 0;
    for (const section of sections) {
      await post(`${A}/section-subjects`, { sectionId: section.id, subjectId: world.math.id }, inY());
      await post(`${A}/section-subjects`, { sectionId: section.id, subjectId: world.english.id }, inY());
      for (let k = 0; k < 4; k++) {
        const student = (
          await post("/api/v1/users/students", {
            user: person(`hw${n++}`),
            parents: [],
            noGuardianReason: "Test pupil",
            enrollment: { academicYearId: t.year.id, sectionId: section.id }
          })
        ).data;
        t.students.push({ ...student, sectionId: section.id, classId: section.classId });
      }
    }

    /* Registers of every kind on every day of the year, the kinds rotating by day and
       section (a whole-day register; forenoon and afternoon; four periods; a forenoon
       alone; none; a day register with periods and a forenoon too), and marks of every
       status, some students left unmarked in a register taken */
    await h.pool.query(
      `WITH plan(pattern, kind, period) AS (
         VALUES (0, 'DAY', 0), (1, 'FORENOON', 0), (1, 'AFTERNOON', 0),
                (2, 'PERIOD', 1), (2, 'PERIOD', 2), (2, 'PERIOD', 3), (2, 'PERIOD', 4),
                (3, 'FORENOON', 0),
                (5, 'DAY', 0), (5, 'PERIOD', 1), (5, 'PERIOD', 2), (5, 'FORENOON', 0)
       ), days AS (
         SELECT d::date AS day, row_number() OVER (ORDER BY d) AS n
         FROM generate_series($3::date, $4::date, interval '1 day') d
       )
       INSERT INTO attendance_sessions (tenant_id, academic_year_id, section_id, date, kind, period_number, taken_by)
       SELECT $1, $2, s.id, days.day, plan.kind::attendance_kind, plan.period, $5
       FROM unnest($6::uuid[]) WITH ORDINALITY AS s(id, i)
       CROSS JOIN days
       JOIN plan ON plan.pattern = (days.n + s.i) % 6`,
      [h.tenant.id, t.year.id, t.year.startDate, t.year.endDate, h.admin.id, sections.map(s => s.id)]
    );
    await h.pool.query(
      `INSERT INTO attendance_records
         (tenant_id, session_id, academic_year_id, section_id, student_id, date, kind, period_number, status)
       SELECT ses.tenant_id, ses.id, ses.academic_year_id, ses.section_id, e.student_id, ses.date, ses.kind,
              ses.period_number,
              (ARRAY['PRESENT','PRESENT','PRESENT','PRESENT','ABSENT','LATE','HALF_DAY','EXCUSED'])
                [1 + abs(hashtext(e.student_id::text || ses.id::text)) % 8]::attendance_status
       FROM attendance_sessions ses
       JOIN student_enrollments e ON e.section_id = ses.section_id
       WHERE ses.section_id = ANY($1::uuid[])
         AND abs(hashtext(ses.id::text || e.student_id::text || 'unmarked')) % 9 <> 0`,
      [sections.map(s => s.id)]
    );

    /* Two exams: Half Yearly in every section, Annual in Class 1 only; marks for all */
    t.halfYearly = (
      await post(`${A}/exams`, { examName: "Half Yearly 24", startDate: "2024-11-04", endDate: "2024-11-09" }, inY())
    ).data;
    t.annual = (
      await post(`${A}/exams`, { examName: "Annual 24", startDate: "2025-02-03", endDate: "2025-02-08" }, inY())
    ).data;
    const marks = [];
    const addPapers = async (exam, list) => {
      for (const section of list) {
        for (const subject of [world.math, world.english]) {
          const paper = (
            await post(
              `${A}/exams/${exam.id}/papers`,
              {
                sectionId: section.id,
                subjectId: subject.id,
                maxMarks: 100,
                passMarks: 35
              },
              inY()
            )
          ).data;
          t.students
            .filter(s => s.sectionId === section.id)
            .forEach((student, k) =>
              marks.push(
                k === 3 && subject === world.english
                  ? { studentId: student.id, examPaperId: paper.id, isAbsent: true }
                  : { studentId: student.id, examPaperId: paper.id, marksObtained: 30 + ((k * 17 + marks.length) % 70) }
              )
            );
        }
      }
    };
    await addPapers(t.halfYearly, sections);
    await addPapers(t.annual, t.c1Sections);
    await post(`${A}/marks/bulk`, { marks }, inY(), 200);
    t.scheme = (
      await post(
        `${A}/assessment-schemes`,
        {
          name: "Year 24",
          exams: [
            { examId: t.halfYearly.id, weight: 40 },
            { examId: t.annual.id, weight: 60 }
          ]
        },
        inY()
      )
    ).data;
  });

  it("totals many sections at once with the per-section summary's figures", async () => {
    const academicYear = await h.inSchool(() => m.academicYearService.findById(ctx(), t.year.id));
    const sectionIds = t.sections.map(s => s.id);
    const { result: totals } = await measure(() =>
      m.attendanceService.sectionsTotals(ctx(), { academicYear, sectionIds })
    );
    assert.equal(totals.basis, "DAYS");
    assert.ok(totals.workingDays > 200, `a whole year of working days (${totals.workingDays})`);
    let checked = 0;
    for (const section of t.sections) {
      const summary = await h.inSchool(() => m.attendanceService.sectionSummary(ctx(), { sectionId: section.id }));
      assert.equal(summary.workingDays, totals.workingDays);
      const rows = totals.sections.get(section.id);
      assert.equal(rows.length, 4);
      summary.students.forEach((student, i) => {
        const { subjects: _subjects, ...expected } = student;
        const { enrollmentId, admissionNumber, ...actual } = rows[i];
        assert.ok(enrollmentId && admissionNumber);
        assert.deepEqual(actual, expected);
        checked++;
      });
    }
    assert.equal(checked, 48);
    /* The fixture has every kind of day */
    const all = [...totals.sections.values()].flat();
    for (const status of ["PRESENT", "ABSENT", "LATE", "HALF_DAY", "EXCUSED"]) {
      assert.ok(
        all.some(s => s.counts[status] > 0),
        `someone was ${status}`
      );
    }
    assert.ok(all.every(s => s.unmarked > 0 && s.periods?.held > 0));
  });

  it("matches the per-section summary in every section of every year, period-wise days included", async () => {
    const { rows } = await h.pool.query(
      "SELECT s.id, s.academic_year_id FROM sections s JOIN academic_years y ON y.id = s.academic_year_id WHERE y.archived_at IS NULL"
    );
    const byYear = Map.groupBy(rows, row => row.academic_year_id);
    let compared = 0;
    for (const [yearId, list] of byYear) {
      const academicYear = await h.inSchool(() => m.academicYearService.findById(ctx(), yearId));
      const ranges = [{}];
      /* The current year from its period-wise days only (D-66, set by 22-attendance-modes) */
      if (yearId === world.y1.id) ranges.push({ from: "2026-08-06" });
      for (const range of ranges) {
        let totals;
        try {
          totals = await h.inSchool(() =>
            m.attendanceService.sectionsTotals(ctx(), { academicYear, sectionIds: list.map(r => r.id), ...range })
          );
        } catch (error) {
          /* a year that has not started yet has no range to total */
          if (error.status === 422) continue;
          throw error;
        }
        for (const { id } of list) {
          const summary = await h.inSchool(() =>
            m.attendanceService.sectionSummary(ctx(), { sectionId: id, ...range })
          );
          assert.equal(totals.basis, summary.basis);
          const mine = totals.sections.get(id);
          assert.equal(mine.length, summary.students.length);
          summary.students.forEach((student, i) => {
            const { subjects: _subjects, ...expected } = student;
            const { enrollmentId: _e, admissionNumber: _a, ...actual } = mine[i];
            assert.deepEqual(actual, expected, `section ${id} ${JSON.stringify(range)}`);
            compared++;
          });
        }
      }
    }
    assert.ok(compared > 48, `compared ${compared} students`);
  });

  it("takes the same number of queries for one section or twelve", async t2 => {
    const academicYear = await h.inSchool(() => m.academicYearService.findById(ctx(), t.year.id));
    const one = await measure(() =>
      m.attendanceService.sectionsTotals(ctx(), { academicYear, sectionIds: [t.sections[0].id] })
    );
    const twelve = await measure(() =>
      m.attendanceService.sectionsTotals(ctx(), { academicYear, sectionIds: t.sections.map(s => s.id) })
    );
    assert.equal(twelve.queries, one.queries);
    let perSection = 0;
    let perSectionMs = 0;
    for (const section of t.sections) {
      const { queries, ms } = await measure(() => m.attendanceService.sectionSummary(ctx(), { sectionId: section.id }));
      perSection += queries;
      perSectionMs += ms;
    }
    t2.diagnostic(
      `attendance totals, 12 sections: ${twelve.queries} queries ${twelve.ms} ms at once; ${perSection} queries ${perSectionMs} ms section by section`
    );

    /* Exam eligibility: the whole exam (12 sections) or one section */
    const wholeExam = await measure(() => m.examEligibilityService.evaluate(ctx(), t.halfYearly.id));
    const oneSection = await measure(() =>
      m.examEligibilityService.evaluate(ctx(), t.halfYearly.id, { sectionId: t.sections[0].id })
    );
    assert.equal(wholeExam.result.totals.students, 48);
    assert.equal(oneSection.result.totals.students, 4);
    assert.ok(
      wholeExam.queries <= oneSection.queries + 1,
      `eligibility: ${wholeExam.queries} queries for 12 sections, ${oneSection.queries} for one`
    );
    t2.diagnostic(
      `exam eligibility: ${wholeExam.queries} queries ${wholeExam.ms} ms for 12 sections, ${oneSection.queries} for one`
    );

    /* Report cards of an exam in 12 sections, or in 2 */
    const big = await measure(() => m.reportCardService.forExam(ctx(), t.halfYearly.id));
    const small = await measure(() => m.reportCardService.forExam(ctx(), t.annual.id));
    assert.equal(big.result.length, 12);
    assert.equal(small.result.length, 2);
    assert.ok(big.queries <= small.queries + 2, `report cards: ${big.queries} queries for 12, ${small.queries} for 2`);
    t2.diagnostic(`exam report cards: ${big.queries} queries ${big.ms} ms for 12 sections, ${small.queries} for 2`);

    /* A weighted scheme's sheet: a Class 2 section (ranked among 10) or a Class 1 one (among 2) */
    const ten = await measure(() => m.schemeResultService.forSection(ctx(), t.scheme.id, t.c2Sections[0].id));
    const two = await measure(() => m.schemeResultService.forSection(ctx(), t.scheme.id, t.c1Sections[0].id));
    assert.equal(ten.result.students.length, 4);
    assert.ok(
      ten.queries <= two.queries + 2,
      `scheme: ${ten.queries} queries among 10 sections, ${two.queries} among 2`
    );
    t2.diagnostic(`scheme sheet: ${ten.queries} queries ${ten.ms} ms among 10 sections, ${two.queries} among 2`);

    /* Low attendance (this year): every section, or one */
    const every = await measure(() => m.lowAttendanceService.list(ctx()));
    const single = await measure(() => m.lowAttendanceService.list(ctx(), { sectionId: world.s1A.id }));
    assert.ok(
      every.queries <= single.queries + 1,
      `low attendance: ${every.queries} for all, ${single.queries} for one`
    );
    t2.diagnostic(
      `low attendance: ${every.queries} queries ${every.ms} ms for every section, ${single.queries} for one`
    );
  });

  it("serves the same eligibility and report cards over HTTP", async () => {
    const eligibility = await get(`${A}/exams/${t.halfYearly.id}/eligibility`);
    assert.equal(eligibility.data.totals.students, 48);
    assert.deepEqual(
      eligibility.data.sections.map(s => s.section.name),
      [...t.c1Sections, ...t.c2Sections].map(s => `Class ${s.classId === world.c1.id ? 1 : 2}-${s.sectionName}`)
    );
    const sheet = await get(`${A}/report-cards/sections/${t.c2Sections[3].id}?examId=${t.halfYearly.id}`);
    assert.equal(sheet.data.students.length, 4);
  });
});

describe("heavy work: bulk invoice generation in the background (AUD-021)", () => {
  const original = {};
  after(async () => {
    Object.assign(m.generationLimits, original);
    await h.pool.query("DROP TRIGGER IF EXISTS heavy_fail ON invoices");
    await h.pool.query("DROP FUNCTION IF EXISTS heavy_fail()");
  });

  before(async () => {
    await load();
    Object.assign(original, m.generationLimits);
    /* Small limits so forty students make several batches */
    Object.assign(m.generationLimits, { inlineMaxStudents: 25, batchStudents: 15 });
    t.plan = (
      await post(
        `${F}/installment-plans`,
        {
          name: "Halves 24",
          installments: [
            { name: "H1", dueDate: "2024-06-20", sharePercent: 50 },
            { name: "H2", dueDate: "2024-11-20", sharePercent: 50 }
          ]
        },
        inY()
      )
    ).data;
    t.structure = (
      await post(
        `${F}/fee-structures`,
        {
          name: "Class 2 Fees 24",
          classId: world.c2.id,
          items: [{ feeHeadId: world.tuition.id, amount: 1200 }],
          installmentPlanIds: [t.plan.id],
          defaultInstallmentPlanId: t.plan.id
        },
        inY()
      )
    ).data;
    t.billed = t.students
      .filter(s => s.classId === world.c2.id)
      .map(s => s.id)
      .sort();
    assert.equal(t.billed.length, 40);
  });

  const invoicesOf = async () =>
    (
      await h.pool.query(
        "SELECT id, student_id, plan_installment_id, invoice_number, total FROM invoices WHERE fee_structure_id = $1 AND status <> 'CANCELLED'",
        [t.structure.id]
      )
    ).rows;
  const run = id => get(`${F}/invoices/generation-runs/${id}`);

  it("issues a small generation at once, recording its run", async () => {
    const issued = await post(`${F}/invoices/generation`, {
      feeStructureId: t.structure.id,
      studentIds: t.billed.slice(0, 5)
    });
    assert.deepEqual([issued.data.created, issued.data.skipped], [10, 0]);
    assert.ok(issued.data.runId);
    const recorded = await run(issued.data.runId);
    assert.deepEqual(
      [recorded.data.status, recorded.data.studentsDone, recorded.data.created, recorded.data.progress],
      ["COMPLETED", 5, 10, 100]
    );
    assert.equal(recorded.message, "Invoice generation finished: 10 invoices issued, 0 already invoiced");
  });

  it("works batch by batch: a failed batch leaves the earlier ones, and the run resumes after them", async t2 => {
    /* A run that had done its first five students (above) when it stopped */
    const {
      rows: [row]
    } = await h.pool.query(
      `INSERT INTO invoice_generation_runs
         (tenant_id, fee_structure_id, academic_year_id, status, request, student_ids, through_date, issue_date,
          students_total, students_done, invoices_created, by_plan, created_by, started_at)
       VALUES ($1, $2, $3, 'RUNNING', '{}', $4, $5, $6, 40, 5, 10, $7, $8, now()) RETURNING id`,
      [
        h.tenant.id,
        t.structure.id,
        t.year.id,
        JSON.stringify(t.billed),
        t.year.endDate,
        "2024-06-10",
        JSON.stringify({ [t.plan.id]: 10 }),
        h.admin.id
      ]
    );
    t.resumedRun = row.id;

    /* While it is open, no second run of the structure starts */
    const twice = await request("POST", `${F}/invoices/generation`, {
      body: { feeStructureId: t.structure.id, background: true }
    });
    assert.equal(twice.status, 409);
    assert.equal(
      twice.body.message,
      "Invoices for Class 2 Fees 24 are already being generated. Wait for that run to finish; it skips what is already invoiced."
    );

    /* The second batch (students 20..34) fails on its 6th student */
    await h.pool.query(
      `CREATE FUNCTION heavy_fail() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.student_id = '${t.billed[25]}' THEN RAISE EXCEPTION 'injected failure'; END IF;
         RETURN NEW;
       END $$`
    );
    await h.pool.query(
      "CREATE TRIGGER heavy_fail BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION heavy_fail()"
    );
    const job = { tenantId: h.tenant.id, userId: h.admin.id, role: "ADMIN", runId: t.resumedRun };
    await assert.rejects(
      h.inSchool(() => m.invoiceIssuingService.runGeneration(job, { final: false })),
      error => /injected failure/.test(`${error.message} ${error.cause?.message}`)
    );
    const stopped = await run(t.resumedRun);
    assert.deepEqual([stopped.data.status, stopped.data.studentsDone, stopped.data.created], ["RUNNING", 20, 40]);
    assert.equal(stopped.data.progress, 50);
    assert.equal(stopped.message, "Invoice generation running: 20 of 40 students done");
    const partial = await invoicesOf();
    assert.equal(partial.length, 40, "five + fifteen students' invoices: the failed batch left none");
    assert.ok(!partial.some(i => t.billed.slice(20).includes(i.student_id)));

    /* Fixed: the next attempt carries on from student 20 */
    await h.pool.query("DROP TRIGGER heavy_fail ON invoices");
    const resumed = await measure(() => m.invoiceIssuingService.runGeneration(job, { final: true }));
    const done = await run(t.resumedRun);
    assert.deepEqual(
      [done.data.status, done.data.studentsDone, done.data.created, done.data.skipped, done.data.progress],
      ["COMPLETED", 40, 80, 0, 100]
    );
    assert.deepEqual(
      done.data.byPlan.map(p => [p.name, p.invoices]),
      [["Halves 24", 80]]
    );
    assert.ok(done.data.finishedAt && !done.data.error);
    /* Two batches (20 students, 40 invoices with their lines and ledger entries) */
    assert.ok(resumed.queries < 60, `a handful of statements per batch, not per invoice (${resumed.queries})`);
    t2.diagnostic(
      `background run, 2 batches (20 students, 40 invoices): ${resumed.queries} statements, ${resumed.ms} ms`
    );
  });

  it("keeps every installment invoiced once, numbered in order, with its ledger entry", async () => {
    const invoices = await invoicesOf();
    assert.equal(invoices.length, 80);
    assert.equal(new Set(invoices.map(i => `${i.student_id}|${i.plan_installment_id}`)).size, 80);
    assert.equal(new Set(invoices.map(i => i.invoice_number)).size, 80);
    const numbers = invoices.map(i => Number(i.invoice_number.slice(-6))).sort((a, b) => a - b);
    assert.equal(numbers.at(-1) - numbers[0], 79, "no number skipped or taken twice");
    assert.ok(invoices.every(i => /^INV24-\d{6}$/.test(i.invoice_number)));

    const { rows: entries } = await h.pool.query(
      `SELECT e.source_id, e.event, e.total, e.entry_date::text AS entry_date,
              sum(l.debit) AS debit, sum(l.credit) AS credit,
              sum(l.debit) FILTER (WHERE l.student_id IS NOT NULL) AS receivable,
              min(l.student_id::text) AS student_id
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
       WHERE e.source_type = 'INVOICE' AND e.source_id = ANY($1::uuid[])
       GROUP BY e.id`,
      [invoices.map(i => i.id)]
    );
    assert.equal(entries.length, 80);
    const invoiceOf = new Map(invoices.map(i => [i.id, i]));
    for (const entry of entries) {
      const invoice = invoiceOf.get(entry.source_id);
      assert.equal(entry.event, "issued");
      assert.equal(entry.debit, entry.credit);
      assert.equal(Number(entry.total), Number(invoice.total));
      assert.equal(Number(entry.receivable), Number(invoice.total));
      assert.equal(entry.student_id, invoice.student_id);
    }
    assert.ok(invoices.every(i => Number(i.total) === 600));
  });

  it("queues a large generation and reports its progress and result", async () => {
    const queued = await request("POST", `${F}/invoices/generation`, { body: { feeStructureId: t.structure.id } });
    assert.equal(queued.status, 202);
    assert.equal(queued.body.message, "Invoice generation queued for 40 students; follow its progress in the run");
    assert.equal(queued.headers.get("location"), `${F}/invoices/generation-runs/${queued.body.data.id}`);
    assert.deepEqual([queued.body.data.status, queued.body.data.studentsTotal], ["QUEUED", 40]);
    assert.equal("studentIds" in queued.body.data, false);

    await settleJobs();
    const finished = await run(queued.body.data.id);
    assert.deepEqual(
      [finished.data.status, finished.data.studentsDone, finished.data.created, finished.data.skipped],
      ["COMPLETED", 40, 0, 80],
      "everything was already invoiced: nothing twice"
    );
    assert.equal((await invoicesOf()).length, 80);

    const runs = await get(`${F}/invoices/generation-runs?feeStructureId=${t.structure.id}`);
    assert.equal(runs.meta.total, 3);
    assert.deepEqual(
      runs.data.map(r => r.status),
      ["COMPLETED", "COMPLETED", "COMPLETED"]
    );
    assert.equal((await get(`${F}/invoices/generation-runs?status=FAILED`)).meta.total, 0);
    await get(`${F}/invoices/generation-runs/${crypto.randomUUID()}`, {}, 404);
    await get(`${F}/invoices/generation-runs`, { as: h.tokens.teacher }, 403);
  });

  it("marks a run that keeps failing as FAILED, with the reason", async () => {
    const {
      rows: [row]
    } = await h.pool.query(
      `INSERT INTO invoice_generation_runs
         (tenant_id, fee_structure_id, academic_year_id, status, request, student_ids, through_date, issue_date,
          students_total)
       VALUES ($1, $2, $3, 'QUEUED', '{}', $4, $5, $6, 1) RETURNING id`,
      [h.tenant.id, t.structure.id, t.year.id, JSON.stringify([crypto.randomUUID()]), t.year.endDate, "2024-06-10"]
    );
    const job = { tenantId: h.tenant.id, userId: h.admin.id, role: "ADMIN", runId: row.id };
    await assert.rejects(h.inSchool(() => m.invoiceIssuingService.runGeneration(job, { final: true })));
    const failed = await run(row.id);
    assert.equal(failed.data.status, "FAILED");
    assert.ok(failed.data.error);
    assert.match(failed.message, /^Invoice generation stopped: /);
    /* A finished run is left alone when its job runs again */
    await h.inSchool(() => m.invoiceIssuingService.runGeneration(job));
    assert.equal((await run(row.id)).data.status, "FAILED");
  });
});
