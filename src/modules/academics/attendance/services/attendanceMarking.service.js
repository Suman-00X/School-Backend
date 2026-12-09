/* Taking and changing registers: record a register, remove a mark, excuse absences for approved leave */
import { transaction } from "../../../../common/database/postgres.js";
import { isVersion } from "../../../../common/database/repository.js";
import { publish } from "../../../../common/events/events.js";
import { notFound, staleVersion, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../academic-years/index.js";
import { enrollmentService } from "../../enrollments/index.js";
import { lockKey } from "../../shared/utils/locks.util.js";
import { substitutionService } from "../../substitutions/index.js";
import {
  attendancePolicyRepository,
  attendanceRecordRepository,
  attendanceSessionRepository
} from "../repositories/attendance.repository.js";
import {
  assertKindFits,
  assertNotFree,
  assertPeriodRecorder,
  assertSessionRecorder,
  isSubstitute,
  lessonAt,
  subjectOf
} from "./attendanceAccess.service.js";
import { emptyCounts } from "./attendanceCalculation.service.js";
import {
  checkLock,
  closureOf,
  loadSection,
  namesOf,
  policyForWrite,
  registerLabel
} from "./attendanceHelpers.service.js";
import { attendanceModeService } from "./attendanceMode.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const ATTENDANCE_RECORDED = "academics.attendance.recorded";

const SESSION_KINDS = ["FORENOON", "AFTERNOON"];

export const attendanceMarkingService = {
  /* Take (or retake) a register. -> { session, summary, created } */
  record: async (
    ctx,
    { sectionId, date, kind: requestedKind, periodNumber = 0, subjectId, remarks, records, overrideReason, version }
  ) => {
    const kind = requestedKind ?? (periodNumber ? "PERIOD" : "DAY");
    const { section, academicYear } = await loadSection(ctx, sectionId);

    /* Period registers: a teacher of the section (substitutes included) or the timetabled one */
    const lesson = kind === "PERIOD" ? await lessonAt(ctx, section, date, periodNumber) : null;
    if (lesson) await assertPeriodRecorder(ctx, section, lesson, date);
    else await assertSessionRecorder(ctx, section, kind);
    /* A planned substitute's subject is the register's unless another one is sent */
    const plan = lesson?.slot ? await substitutionService.planAt(ctx, { timetableSlotId: lesson.slot.id, date }) : null;

    const today = await tenantToday(ctx.tenantId);
    if (date > today) throw unprocessable("Attendance cannot be recorded for a future date");
    const closure = await closureOf(ctx, academicYear, date);
    if (closure) throw unprocessable(`Attendance cannot be recorded on ${date}: it is ${closure}`);
    if (SESSION_KINDS.includes(kind) && records.some(record => record.status === "HALF_DAY")) {
      throw unprocessable(
        "HALF_DAY is not used in forenoon and afternoon registers: mark the session PRESENT, LATE, ABSENT or EXCUSED (present in one session and absent in the other makes a half day)"
      );
    }

    const roster = await enrollmentService.findRoster(ctx, sectionId);
    const enrolled = new Set(roster.map(enrollment => enrollment.studentId));
    const strangers = records.filter(record => !enrolled.has(record.studentId)).map(record => record.studentId);
    if (strangers.length) {
      throw unprocessable(
        `${plural(strangers.length, "student")} ${strangers.length === 1 ? "is" : "are"} not enrolled in this section: ${strangers.join(", ")}`
      );
    }

    const { id: policyId } = await attendancePolicyRepository.ensure(ctx.tenantId);
    const result = await transaction(async tx => {
      const policy = await policyForWrite(ctx, policyId, date, today, tx);
      const mode = await attendanceModeService.modeOn(ctx, date, { dbc: tx });
      assertKindFits(mode, kind, date);
      const subject = lesson
        ? await subjectOf(ctx, section, date, lesson, subjectId ?? plan?.subjectId ?? undefined)
        : null;
      /* A trigger holds the same line against a free period marked meanwhile */
      if (lesson) await assertNotFree(ctx, section, date, lesson.period, { dbc: tx });
      const substitute = lesson ? await isSubstitute(ctx, lesson) : false;
      const override = checkLock(ctx, policy, date, today, overrideReason);

      /* One save of a register at a time. `version` (from GET /register; null: not taken then)
         refuses a save over a register someone else saved after it was opened (AUD-054). */
      await lockKey(tx, "attendance-register", ctx.tenantId, sectionId, date, kind, periodNumber);
      if (version !== undefined) {
        const current = await attendanceSessionRepository.lockAt(
          ctx.tenantId,
          { sectionId, date, kind, periodNumber },
          { dbc: tx }
        );
        if (version === null ? current : !isVersion(current?.updatedAt, version)) {
          const by = current ? (await namesOf(ctx, [current.takenBy])).get(current.takenBy) : null;
          throw staleVersion(
            current && {
              id: current.id,
              takenBy: current.takenBy,
              takenByName: by ?? null,
              takenAt: current.takenAt,
              version: current.updatedAt
            },
            {
              message: current
                ? `${by ?? "Someone else"} saved this register after you opened it, so your marks were not saved. Reload it to see theirs, then make your changes again.`
                : "This register was removed after you opened it, so your marks were not saved. Reload it, then take it again."
            }
          );
        }
      }

      const session = await attendanceSessionRepository.upsert(
        ctx.tenantId,
        {
          academicYearId: academicYear.id,
          sectionId,
          date,
          kind,
          periodNumber,
          subjectId: subject?.id ?? null,
          takenBy: ctx.userId,
          isSubstitute: substitute,
          remarks: remarks ?? null,
          lockOverrideReason: override?.lockOverrideReason ?? null,
          lockOverriddenBy: override?.lockOverriddenBy ?? null,
          lockOverriddenAt: override?.lockOverriddenAt ?? null
        },
        { dbc: tx }
      );
      await attendanceRecordRepository.upsertMany(
        ctx.tenantId,
        records.map(record => ({
          sessionId: session.id,
          academicYearId: academicYear.id,
          sectionId,
          studentId: record.studentId,
          date,
          kind,
          periodNumber,
          status: record.status,
          remarks: record.remarks ?? null
        })),
        { dbc: tx }
      );
      return { session, mode, subject, substitute, override };
    });

    const counts = emptyCounts();
    for (const record of records) counts[record.status]++;
    const { subject } = result;

    await publish(ATTENDANCE_RECORDED, {
      tenantId: ctx.tenantId,
      sessionId: result.session.id,
      sectionId,
      date,
      kind,
      periodNumber,
      absentStudentIds: records.filter(r => r.status === "ABSENT").map(r => r.studentId)
    });

    return {
      created: result.session.created,
      overridden: Boolean(result.override),
      session: {
        id: result.session.id,
        sectionId,
        sectionName: section.sectionName,
        date,
        mode: result.mode,
        kind,
        periodNumber,
        label: registerLabel({
          kind,
          periodNumber,
          periodName: lesson?.period.name,
          subjectName: subject?.subjectName
        }),
        subject: subject && { id: subject.id, subjectName: subject.subjectName },
        takenBy: ctx.userId,
        takenByName: (await namesOf(ctx, [ctx.userId])).get(ctx.userId) ?? null,
        substitute: result.substitute,
        /* The register's new version, for the next save */
        version: result.session.updatedAt
      },
      summary: { rosterSize: roster.length, marked: records.length, unmarked: roster.length - records.length, counts }
    };
  },

  /* Remove one student's mark from a register: the student is unmarked again. Whoever may
     take the register may do it, under the same edit-window lock (D-08) and archived-year
     rules. A register goes with its last mark (a register nobody is marked in is not taken).
     -> { studentId, date, kind, periodNumber, label, registerRemoved, overridden } */
  removeMark: async (ctx, { sectionId, date, kind: requestedKind, periodNumber = 0, studentId, overrideReason }) => {
    const kind = requestedKind ?? (periodNumber ? "PERIOD" : "DAY");
    const { section, academicYear } = await loadSection(ctx, sectionId);
    await academicYearService.assertWritable(ctx, academicYear.id);

    const lesson = kind === "PERIOD" ? await lessonAt(ctx, section, date, periodNumber) : null;
    if (lesson) await assertPeriodRecorder(ctx, section, lesson, date);
    else await assertSessionRecorder(ctx, section, kind);

    const today = await tenantToday(ctx.tenantId);
    const { id: policyId } = await attendancePolicyRepository.ensure(ctx.tenantId);
    const result = await transaction(async tx => {
      const policy = await policyForWrite(ctx, policyId, date, today, tx);
      const session = await attendanceSessionRepository.lockAt(
        ctx.tenantId,
        { sectionId, date, kind, periodNumber },
        { dbc: tx }
      );
      const mark = session
        ? await attendanceRecordRepository.findMark(ctx.tenantId, { sessionId: session.id, studentId }, { dbc: tx })
        : null;
      if (!mark) throw notFound("Attendance mark for this student in the register");
      const override = checkLock(ctx, policy, date, today, overrideReason);

      await attendanceRecordRepository.update(ctx.tenantId, mark.id, { isActive: false }, { dbc: tx });
      const left = await attendanceRecordRepository.countInSession(ctx.tenantId, session.id, { dbc: tx });
      /* touch: the register has a new version (a save from before this removal is refused) */
      await attendanceSessionRepository.update(
        ctx.tenantId,
        session.id,
        { ...(!left && { isActive: false }), ...override },
        { dbc: tx, touch: true }
      );
      return { session, registerRemoved: !left, override };
    });

    return {
      studentId,
      sectionId,
      date,
      kind,
      periodNumber,
      label: registerLabel({ kind, periodNumber, periodName: lesson?.period.name }),
      registerRemoved: result.registerRemoved,
      overridden: Boolean(result.override)
    };
  },

  /* For approved student leave: the student's ABSENT marks on those dates, in registers of
     these kinds, become EXCUSED, locked registers included (the leave is the record of why)
     -> the marks changed */
  excuseForLeave: (ctx, { studentId, dates, kinds }, { dbc } = {}) =>
    dates.length
      ? attendanceRecordRepository.excuseAbsences(
          ctx.tenantId,
          { studentId, dates, kinds, remarks: "On approved leave" },
          { dbc }
        )
      : []
};
