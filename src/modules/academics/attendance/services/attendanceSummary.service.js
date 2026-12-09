/* Reading attendance: a section's register for a day, section and school-wide totals, one student's days */
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { isoWeekday } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../academic-years/index.js";
import { enrollmentService } from "../../enrollments/index.js";
import { ATTENDANCE_MODE_KINDS } from "../../shared/constants/academic.constants.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { timetableService } from "../../timetable/index.js";
import {
  attendanceFreePeriodRepository,
  attendancePolicyRepository,
  attendanceRecordRepository,
  attendanceSessionRepository
} from "../repositories/attendance.repository.js";
import { assertTimetabledReader } from "./attendanceAccess.service.js";
import { dayOf, modeSegments, registerKey, summariseDays, summariseTotals } from "./attendanceCalculation.service.js";
import {
  freeView,
  groupBy,
  loadSection,
  lockState,
  marksByStudentDay,
  namesOf,
  NO_MARKS,
  overrideView,
  rangeOf,
  registerLabel,
  sectionView
} from "./attendanceHelpers.service.js";
import { attendanceModeService } from "./attendanceMode.service.js";

export const attendanceSummaryService = {
  /* A section's day: the registers the school's mode expects (and any taken), the free
     periods with their reason, and every enrolled student's marks. With `kind` (and
     periodNumber for a period), or in DAILY mode, one register; otherwise the whole day,
     with each student's day status. A teacher outside the section reads nothing, except
     the slot's timetabled teacher: that one period's register. */
  register: async (ctx, { sectionId, date, kind, periodNumber }) => {
    const { section } = await loadSection(ctx, sectionId);
    const outsider = !(await teachingScope.canAccessSection(ctx, sectionId));
    if (outsider) await assertTimetabledReader(ctx, section, { date, kind, periodNumber });

    const day = { sectionIds: [sectionId], from: date, to: date };
    const [mode, sessions, free, marks, roster, policy, today] = await Promise.all([
      attendanceModeService.modeOn(ctx, date),
      attendanceSessionRepository.findInRange(ctx.tenantId, day),
      attendanceFreePeriodRepository.findInRange(ctx.tenantId, day),
      attendanceRecordRepository.findInRange(ctx.tenantId, { sectionId, from: date, to: date }),
      enrollmentService.findRoster(ctx, sectionId),
      attendancePolicyRepository.ensure(ctx.tenantId),
      tenantToday(ctx.tenantId)
    ]);

    /* Expected registers of the mode, then any other register taken or period freed that day */
    let expected = ATTENDANCE_MODE_KINDS[mode].filter(k => k !== "PERIOD").map(k => ({ kind: k, periodNumber: 0 }));
    if (mode === "PERIOD_WISE") {
      expected = (await timetableService.lessonsOf(ctx, sectionId))
        .filter(lesson => lesson.weekday === isoWeekday(date))
        .map(lesson => ({
          kind: "PERIOD",
          periodNumber: lesson.period.periodNumber,
          periodName: lesson.period.name,
          subject: lesson.subject,
          teacher: lesson.teacher
        }));
    }
    const names = await namesOf(ctx, [
      ...sessions.flatMap(session => [session.takenBy, session.lockOverriddenBy]),
      ...free.flatMap(row => [row.markedBy, row.lockOverriddenBy])
    ]);
    const taken = new Map(sessions.map(session => [registerKey(session), session]));
    const freed = new Map(free.map(row => [registerKey({ kind: "PERIOD", periodNumber: row.periodNumber }), row]));
    const all = [...expected];
    for (const other of [...sessions, ...free.map(row => ({ kind: "PERIOD", periodNumber: row.periodNumber }))]) {
      if (!all.some(register => registerKey(register) === registerKey(other))) all.push(other);
    }
    all.sort((a, b) => a.periodNumber - b.periodNumber);
    const registers = all.map(register => {
      const session = taken.get(registerKey(register));
      const freePeriod = freed.get(registerKey(register));
      /* The subject taught (a substitute may have taught their own), else the timetable's */
      const subject = session?.subjectId
        ? { id: session.subjectId, subjectName: session.subjectName }
        : (register.subject ?? null);
      return {
        key: registerKey(register),
        kind: register.kind,
        periodNumber: register.periodNumber,
        label: registerLabel({ ...register, subjectName: subject?.subjectName }),
        subject: subject && { id: subject.id, subjectName: subject.subjectName },
        teacher: register.teacher
          ? {
              id: register.teacher.id,
              name: `${register.teacher.user?.firstName ?? ""} ${register.teacher.user?.lastName ?? ""}`.trim()
            }
          : null,
        taken: Boolean(session),
        takenAt: session?.takenAt ?? null,
        /* Send it back when saving the register (null: not taken) */
        version: session?.updatedAt ?? null,
        takenBy: session?.takenBy ?? null,
        takenByName: names.get(session?.takenBy) ?? null,
        substitute: session?.isSubstitute ?? false,
        /* A free period: no register, counted in nobody's attendance */
        free: freePeriod ? freeView(freePeriod, names) : null,
        lockOverride: session ? overrideView(session, names) : null
      };
    });

    const single = kind
      ? { kind, periodNumber: kind === "PERIOD" ? periodNumber : 0 }
      : mode === "DAILY"
        ? { kind: "DAY", periodNumber: 0 }
        : null;
    const singleKey = single && registerKey(single);
    const one =
      single &&
      (registers.find(r => r.key === singleKey) ?? {
        taken: false,
        takenAt: null,
        version: null,
        takenBy: null,
        takenByName: null,
        substitute: false,
        free: null,
        lockOverride: null
      });
    /* Free periods need no register */
    const due = registers.filter(r => !r.free);
    const byStudent = marksByStudentDay(marks);

    return {
      section: sectionView(section),
      date,
      mode,
      kind: single?.kind ?? null,
      periodNumber: single?.periodNumber ?? null,
      taken: one ? one.taken : due.length > 0 && due.every(r => r.taken),
      takenAt: one?.takenAt ?? null,
      /* The register's version: send it back as `version` when saving it */
      version: one?.version ?? null,
      takenBy: one?.takenBy ?? null,
      takenByName: one?.takenByName ?? null,
      substitute: one?.substitute ?? false,
      free: one?.free ?? null,
      ...lockState(policy, date, today),
      lockOverride: one?.lockOverride ?? null,
      /* The timetabled teacher from outside the section: their period only */
      registers: outsider ? registers.filter(r => r.key === singleKey) : registers,
      students: roster.map(enrollment => {
        const own = byStudent.get(`${enrollment.studentId}|${date}`) ?? NO_MARKS;
        const base = {
          studentId: enrollment.studentId,
          rollNumber: enrollment.rollNumber,
          firstName: enrollment.student?.user?.firstName,
          lastName: enrollment.student?.user?.lastName
        };
        if (single)
          return { ...base, status: own.get(singleKey)?.status ?? null, remarks: own.get(singleKey)?.remarks ?? null };
        return {
          ...base,
          status: dayOf(sessions, own, policy.periodPresenceThreshold).status,
          marks: Object.fromEntries(registers.map(r => [r.key, own.get(r.key)?.status ?? null]))
        };
      })
    };
  },

  /* Per-student totals for a section over a date range (defaults: year start..today) */
  sectionSummary: async (ctx, { sectionId, from, to }) => {
    const { section, academicYear } = await loadSection(ctx, sectionId);
    await teachingScope.assertSection(ctx, sectionId);

    const { workingDays, from: rangeFrom, to: rangeTo } = await rangeOf(ctx, academicYear, { from, to });
    const [roster, sessions, marks, modeOn, policy] = await Promise.all([
      enrollmentService.findRoster(ctx, sectionId),
      attendanceSessionRepository.findInRange(ctx.tenantId, { sectionIds: [sectionId], from: rangeFrom, to: rangeTo }),
      attendanceRecordRepository.findInRange(ctx.tenantId, { sectionId, from: rangeFrom, to: rangeTo }),
      attendanceModeService.timeline(ctx),
      attendancePolicyRepository.ensure(ctx.tenantId)
    ]);

    const registersOn = groupBy(sessions, session => session.date);
    const byStudent = marksByStudentDay(marks);
    /* The school may have switched modes within the range: each day has its own */
    const modes = workingDays.map(modeOn);
    const periodWise = workingDays.length > 0 && modes.every(mode => mode === "PERIOD_WISE");

    const students = roster.map(enrollment => ({
      studentId: enrollment.studentId,
      rollNumber: enrollment.rollNumber,
      firstName: enrollment.student?.user?.firstName,
      lastName: enrollment.student?.user?.lastName,
      ...summariseDays(
        workingDays.map(day =>
          dayOf(
            registersOn.get(day) ?? [],
            byStudent.get(`${enrollment.studentId}|${day}`) ?? NO_MARKS,
            policy.periodPresenceThreshold
          )
        ),
        { periodWise }
      )
    }));
    const percentages = students.map(s => s.percentage).filter(p => p !== null);

    return {
      section: sectionView(section),
      from: rangeFrom,
      to: rangeTo,
      workingDays: workingDays.length,
      modes: modeSegments(workingDays, modes),
      basis: periodWise ? "PERIODS" : "DAYS",
      periodPresenceThreshold: policy.periodPresenceThreshold,
      averagePercentage: percentages.length
        ? Math.round((percentages.reduce((a, b) => a + b, 0) / percentages.length) * 10) / 10
        : null,
      students
    };
  },

  /* Per-student totals of many sections of one year at once, for school-wide pages (low
     attendance, exam eligibility, government files; AUD-020): sectionSummary's figures
     without the per-subject breakdown, in a fixed number of queries whatever the number of
     sections, the marks totalled in the database. The caller checks the teaching scope.
     -> { from, to, workingDays, basis, sections: Map(sectionId -> [{ studentId, enrollmentId,
          admissionNumber, rollNumber, firstName, lastName, ...totals }]) } (roster order) */
  sectionsTotals: async (ctx, { academicYear, sectionIds, from, to }) => {
    const { workingDays, from: rangeFrom, to: rangeTo } = await rangeOf(ctx, academicYear, { from, to });
    /* The totals start as soon as the threshold is known, alongside the rosters */
    const [rosters, modeOn, totals] = await Promise.all([
      enrollmentService.findRosters(ctx, sectionIds),
      attendanceModeService.timeline(ctx),
      attendancePolicyRepository.ensure(ctx.tenantId).then(policy =>
        attendanceRecordRepository.totalsBySectionStudent(ctx.tenantId, {
          sectionIds,
          days: workingDays,
          threshold: policy.periodPresenceThreshold
        })
      )
    ]);
    const totalsOf = new Map(totals.map(row => [`${row.sectionId}|${row.studentId}`, row]));
    const periodWise = workingDays.length > 0 && workingDays.every(day => modeOn(day) === "PERIOD_WISE");
    const sections = new Map(
      sectionIds.map(sectionId => [
        sectionId,
        (rosters.get(sectionId) ?? []).map(enrollment => ({
          studentId: enrollment.studentId,
          enrollmentId: enrollment.id,
          admissionNumber: enrollment.student?.admissionNumber,
          rollNumber: enrollment.rollNumber,
          firstName: enrollment.student?.user?.firstName,
          lastName: enrollment.student?.user?.lastName,
          ...summariseTotals(totalsOf.get(`${sectionId}|${enrollment.studentId}`), workingDays.length, { periodWise })
        }))
      ])
    );
    return {
      from: rangeFrom,
      to: rangeTo,
      workingDays: workingDays.length,
      basis: periodWise ? "PERIODS" : "DAYS",
      sections
    };
  },

  /* One student's days (with each register's mark) and totals in an academic year
     (for staff and the portal) */
  studentAttendance: async (ctx, studentId, { from, to, academicYearId }) => {
    const academicYear = academicYearId
      ? await academicYearService.findById(ctx, academicYearId)
      : await academicYearService.findCurrent(ctx);
    if (!academicYear) throw unprocessable("No academic year found for this request");

    const enrollment = await enrollmentService.findForStudent(ctx, studentId, academicYear.id);
    if (!enrollment) throw notFound("Enrollment for this student in the academic year");
    await teachingScope.assertSection(ctx, enrollment.sectionId);

    const { workingDays, from: rangeFrom, to: rangeTo } = await rangeOf(ctx, academicYear, { from, to });
    const marks = await attendanceRecordRepository.findInRange(ctx.tenantId, {
      studentId,
      academicYearId: academicYear.id,
      from: rangeFrom,
      to: rangeTo
    });
    /* A student who changed section mid-year: each day uses the registers of the section marked in */
    const sectionOn = new Map(marks.map(mark => [mark.date, mark.sectionId]));
    const sectionIds = [...new Set([enrollment.sectionId, ...sectionOn.values()])];
    const [sessions, modeOn, policy] = await Promise.all([
      attendanceSessionRepository.findInRange(ctx.tenantId, { sectionIds, from: rangeFrom, to: rangeTo }),
      attendanceModeService.timeline(ctx),
      attendancePolicyRepository.ensure(ctx.tenantId)
    ]);
    const registersOn = groupBy(sessions, session => `${session.sectionId}|${session.date}`);
    const byStudent = marksByStudentDay(marks);
    const modes = workingDays.map(modeOn);

    const results = workingDays.map(day => {
      const registers = registersOn.get(`${sectionOn.get(day) ?? enrollment.sectionId}|${day}`) ?? [];
      const own = byStudent.get(`${studentId}|${day}`) ?? NO_MARKS;
      return { day, registers, own, result: dayOf(registers, own, policy.periodPresenceThreshold) };
    });

    return {
      studentId,
      academicYearId: academicYear.id,
      from: rangeFrom,
      to: rangeTo,
      mode: modes.at(-1) ?? null,
      periodPresenceThreshold: policy.periodPresenceThreshold,
      ...summariseDays(
        results.map(r => r.result),
        { periodWise: workingDays.length > 0 && modes.every(mode => mode === "PERIOD_WISE") }
      ),
      days: results
        .filter(({ result }) => result.status)
        .map(({ day, registers, own, result }) => ({
          date: day,
          status: result.status,
          remarks: own.get("DAY")?.remarks ?? null,
          attended: result.credit,
          ...(result.periods && { periods: result.periods }),
          breakdown: registers.map(register => ({
            kind: register.kind,
            periodNumber: register.periodNumber,
            label: registerLabel(register),
            subject: register.subjectId ? { id: register.subjectId, subjectName: register.subjectName } : null,
            status: own.get(registerKey(register))?.status ?? null,
            remarks: own.get(registerKey(register))?.remarks ?? null
          }))
        }))
    };
  },

  /* For absence alerts: the periods a student was marked ABSENT in on a day */
  absentPeriods: async (ctx, studentId, date) => {
    const marks = (
      await attendanceRecordRepository.findInRange(ctx.tenantId, { studentId, from: date, to: date })
    ).filter(mark => mark.kind === "PERIOD" && mark.status === "ABSENT");
    if (!marks.length) return [];
    const sessions = await attendanceSessionRepository.findInRange(ctx.tenantId, {
      sectionIds: [...new Set(marks.map(mark => mark.sectionId))],
      from: date,
      to: date
    });
    const subjectOf = new Map(sessions.map(s => [`${s.sectionId}|${registerKey(s)}`, s.subjectName]));
    return marks.map(mark => ({
      periodNumber: mark.periodNumber,
      subjectName: subjectOf.get(`${mark.sectionId}|${registerKey(mark)}`) ?? null
    }));
  },

  /* The school's edit window: how far back a day's attendance can still be changed */
  editWindowDays: async ctx => (await attendancePolicyRepository.ensure(ctx.tenantId)).editWindowDays
};
