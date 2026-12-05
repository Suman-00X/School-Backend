/* Planning cover (ADMIN): the day's plan, candidate teachers, assigning and cancelling plans,
   notifying teachers */
import { gte, inArray } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { sectionService } from "../../sections/index.js";
import { sectionSubjectService } from "../../section-subjects/index.js";
import { lockKey } from "../../shared/utils/locks.util.js";
import { subjectService } from "../../subjects/index.js";
import { teacherAssignmentService } from "../../teacher-assignments/index.js";
import { substitutions } from "../models/substitution.schema.js";
import { substitutionRepository } from "../repositories/substitution.repository.js";
import { AWAY_TEXT, teacherName } from "./absence.service.js";
import { assertPlannable, itemOf, loadDay, unavailability } from "./substitutionCover.service.js";
import {
  byPeriod,
  closureText,
  countBy,
  countsOf,
  dutyView,
  itemView,
  planDetails,
  sectionName,
  teacherRef
} from "./substitutionViews.service.js";

export const SUBSTITUTION_ASSIGNED = "academics.substitution.assigned";
export const SUBSTITUTION_CANCELLED = "academics.substitution.cancelled";

/* Tell the teachers: the one taken off the lesson (the plan may be gone, so the event
   names the lesson), and the one now on it. `lesson`: a plan with planDetails. */
const notify = async (ctx, previous, row, lesson = row) => {
  const before = previous?.substituteTeacherId ?? null;
  if (before && before !== row?.substituteTeacherId) {
    await publish(SUBSTITUTION_CANCELLED, {
      tenantId: ctx.tenantId,
      substitutionId: previous.id,
      teacherId: before,
      date: lesson.date,
      sectionId: lesson.sectionId,
      sectionName: sectionName(lesson.section),
      periodName: lesson.period.name
    });
  }
  if (!row?.substituteTeacherId) return;
  const changed =
    !previous ||
    before !== row.substituteTeacherId ||
    previous.kind !== row.kind ||
    previous.activity !== row.activity ||
    previous.subjectId !== row.subjectId;
  if (changed) {
    await publish(SUBSTITUTION_ASSIGNED, { tenantId: ctx.tenantId, substitutionId: row.id });
  }
};

export const substitutionPlanningService = {
  /* The day's plan: every absent teacher with the lessons they miss and how each is covered,
     the counts, and plans whose teacher is no longer away (leave cancelled, timetable changed) */
  plan: async (ctx, { date } = {}) => {
    const day = await loadDay(ctx, date ?? (await tenantToday(ctx.tenantId)));
    const byTeacher = new Map();
    for (const item of day.items) {
      if (!byTeacher.has(item.lesson.teacherId)) byTeacher.set(item.lesson.teacherId, []);
      byTeacher.get(item.lesson.teacherId).push(item);
    }
    const covered = new Set(day.items.map(item => item.lesson.id));
    return {
      date: day.date,
      today: day.today,
      workingDay: !day.closure,
      closure: day.closure,
      /* Today and later dates can be planned */
      editable: !day.closure && day.date >= day.today,
      counts: countsOf(day.items),
      absentTeachers: [...byTeacher.values()]
        .map(items => {
          const { lesson, mark } = items[0];
          return {
            teacher: { ...teacherRef(lesson.teacher), employeeCode: lesson.teacher.employeeCode },
            status: mark.status,
            checkIn: mark.checkIn,
            checkOut: mark.checkOut,
            remarks: mark.remarks,
            onLeave: Boolean(mark.leaveRequestId),
            periods: items.sort((a, b) => byPeriod(a.lesson, b.lesson)).map(itemView)
          };
        })
        .sort((a, b) => a.teacher.name.localeCompare(b.teacher.name)),
      noLongerNeeded: day.plans.filter(plan => !covered.has(plan.timetableSlotId)).map(dutyView)
    };
  },

  /* Teachers for one lesson, the ones who can take it first: free then, then who teaches
     the section, then who teaches the subject, then the lightest day */
  candidates: async (ctx, { date, timetableSlotId }) => {
    const day = await loadDay(ctx, date);
    if (day.closure) throw unprocessable(`There are no classes on ${date}: it is ${closureText(day.closure)}`);
    const { lesson, plan } = itemOf(day, timetableSlotId);
    const [section, assignments, taught] = await Promise.all([
      sectionService.findById(ctx, lesson.sectionId),
      teacherAssignmentService.findInYear(ctx, day.academicYear.id),
      sectionSubjectService.findForSections(ctx, [lesson.sectionId])
    ]);
    const subjects = await subjectService.findManyByIds(
      ctx,
      taught.map(row => row.subjectId)
    );
    const ofSection = new Set(
      [
        section?.classTeacherId,
        section?.deputyClassTeacherId,
        ...assignments.filter(a => a.sectionId === lesson.sectionId).map(a => a.teacherId)
      ].filter(Boolean)
    );
    const ofSubject = new Set(assignments.filter(a => a.subjectId === lesson.subjectId).map(a => a.teacherId));
    const lessonsOf = countBy(day.lessons, l => l.teacherId);
    const coversOf = countBy(
      day.plans.filter(p => p.substituteTeacherId),
      p => p.substituteTeacherId
    );

    const rows = [...day.absence.teachers.values()]
      .filter(teacher => teacher.id !== lesson.teacherId)
      .map(teacher => {
        const reason = unavailability(day, lesson, teacher.id);
        return {
          teacherId: teacher.id,
          name: teacherName(teacher),
          employeeCode: teacher.employeeCode,
          available: !reason,
          unavailableReason: reason,
          teachesSection: ofSection.has(teacher.id),
          teachesSubject: ofSubject.has(teacher.id),
          lessonsThatDay: lessonsOf.get(teacher.id) ?? 0,
          coversThatDay: coversOf.get(teacher.id) ?? 0,
          current: plan?.substituteTeacherId === teacher.id
        };
      })
      .sort(
        (a, b) =>
          b.available - a.available ||
          b.teachesSection - a.teachesSection ||
          b.teachesSubject - a.teachesSubject ||
          a.lessonsThatDay + a.coversThatDay - (b.lessonsThatDay + b.coversThatDay) ||
          a.name.localeCompare(b.name)
      );
    return {
      date,
      timetableSlotId,
      lesson: itemView({ lesson, plan, ended: false }),
      teachers: rows,
      /* What a substitute may teach instead of the lesson's subject */
      subjects: subjects
        .map(subject => ({ id: subject.id, subjectName: subject.subjectName }))
        .sort((a, b) => a.subjectName.localeCompare(b.subjectName))
    };
  },

  /* Plan one lesson (again: replace its plan). -> { created, item } */
  assign: async (ctx, { date, timetableSlotId, kind, substituteTeacherId, subjectId, activity, note }) => {
    const day = await loadDay(ctx, date);
    assertPlannable(day, day.today);
    const item = itemOf(day, timetableSlotId);
    const { lesson, mark } = item;
    const when = `${lesson.period.name} of ${sectionName(lesson.section)} on ${date}`;

    const values = {
      kind,
      substituteTeacherId: null,
      subjectId: null,
      activity: kind === "ACTIVITY" ? activity : null,
      note: note ?? null
    };
    if (substituteTeacherId) {
      const teacher = day.absence.teachers.get(substituteTeacherId);
      if (!teacher) throw unprocessable("substituteTeacherId does not refer to a teacher with an active account");
      if (teacher.id === lesson.teacherId)
        throw unprocessable(`${teacherName(teacher)} is the absent teacher of ${when}`);
      const reason = unavailability(day, lesson, teacher.id);
      if (reason) throw conflict(`${teacherName(teacher)} cannot take ${when}: ${reason}`);
      values.substituteTeacherId = teacher.id;
    }
    if (kind === "SUBSTITUTE" && subjectId && subjectId !== lesson.subjectId) {
      if (!(await sectionSubjectService.isTaught(ctx, day.academicYear.id, lesson.sectionId, subjectId))) {
        throw unprocessable(`subjectId does not refer to a subject taught in ${sectionName(lesson.section)}`);
      }
      values.subjectId = subjectId;
    }
    if (kind === "NOT_NEEDED" && mark.status !== "HALF_DAY") {
      throw unprocessable(
        `${teacherName(lesson.teacher)} is ${AWAY_TEXT[mark.status]} for the whole day: they cannot take ${when}`
      );
    }

    const { id, previous } = await transaction(async tx => {
      await lockKey(tx, "academics.substitution", ctx.tenantId, timetableSlotId, date);
      const existing = await substitutionRepository.findAt(ctx.tenantId, { timetableSlotId, date }, { dbc: tx });
      const fields = {
        ...values,
        sectionId: lesson.sectionId,
        periodId: lesson.periodId,
        absentTeacherId: lesson.teacherId,
        assignedBy: ctx.userId
      };
      const row = existing
        ? await substitutionRepository.update(ctx.tenantId, existing.id, fields, { dbc: tx })
        : await substitutionRepository.create(
            ctx.tenantId,
            { ...fields, academicYearId: day.academicYear.id, date, timetableSlotId },
            { dbc: tx }
          );
      return { id: row.id, previous: existing };
    });

    const row = await substitutionRepository.findById(ctx.tenantId, id, { with: planDetails });
    await notify(ctx, previous, row);
    return { created: !previous, item: itemView({ ...item, plan: row }) };
  },

  /* Cancel a plan: the lesson needs cover again. -> the cancelled plan */
  cancel: async (ctx, substitutionId) => {
    const row = await substitutionRepository.findById(ctx.tenantId, substitutionId, { with: planDetails });
    if (!row) throw notFound("Substitution");
    if (row.date < (await tenantToday(ctx.tenantId))) {
      throw unprocessable("A past day's plan cannot change");
    }
    const removed = await substitutionRepository.softDelete(ctx.tenantId, row.id);
    if (!removed) throw notFound("Substitution");
    await notify(ctx, row, null, row);
    return dutyView(row);
  },

  /* For the timetable: these lessons are being removed (by hand, or a generated week replacing
     them), so their plans for today and later go too, in the caller's transaction. A past
     day's plan stays as history. -> the cancelled plans: pass them to notifyCancelled once
     the transaction commits */
  cancelForLessons: async (ctx, timetableSlotIds, { dbc }) => {
    if (!timetableSlotIds.length) return [];
    const conditions = [
      inArray(substitutions.timetableSlotId, timetableSlotIds),
      gte(substitutions.date, await tenantToday(ctx.tenantId))
    ];
    const rows = await substitutionRepository.findMany(ctx.tenantId, { conditions, with: planDetails, dbc });
    if (rows.length) await substitutionRepository.softDeleteWhere(ctx.tenantId, conditions, { dbc });
    return rows;
  },

  /* Tell each substitute they are off the lesson, as a cancelled plan does */
  notifyCancelled: async (ctx, plans) => {
    for (const plan of plans) await notify(ctx, plan, null, plan);
  }
};
