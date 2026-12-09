import { subscribe } from "../../../common/events/events.js";
import { claimOnce, releaseClaim } from "../../../common/jobs/claims.js";
import { defineJob, defineSchedule } from "../../../common/jobs/queue.js";
import { getTenant } from "../../../common/tenancy/tenant.service.js";
import env from "../../../common/config/env.config.js";
import { addDays, daysBetween, hourIn, todayIn } from "../../../common/utils/date.util.js";
import { studentService } from "../../users/students/index.js";
import { ATTENDANCE_RECORDED, attendanceService, missingRegisterService } from "../../academics/attendance/index.js";
import { studentLeaveService } from "../../academics/student-leaves/index.js";
import { notificationService } from "../notifications/index.js";
import { recipients } from "../shared/services/recipients.service.js";
import { messages } from "../shared/templates/messages.js";

const SESSION_NAMES = { FORENOON: "forenoon", AFTERNOON: "afternoon" };

/* What the parents hear, and its once-only key (retaking a register never sends it again):
   - DAY: once per student per day;
   - FORENOON / AFTERNOON: once per session missed;
   - PERIOD: once per day, on the first absence, listing the periods missed so far. */
const alertFor = async (ctx, { kind = "DAY", date }, student, studentName, schoolName, today) => {
  const day = `absence-alert:${ctx.tenantId}:${student.id}:${date}`;
  if (SESSION_NAMES[kind]) {
    return {
      key: `${day}:${kind}`,
      data: { studentId: student.id, date, session: kind },
      ...messages.attendanceAbsentSession({ studentName, date, session: SESSION_NAMES[kind], schoolName, today })
    };
  }
  if (kind === "PERIOD") {
    const missed = await attendanceService.absentPeriods(ctx, student.id, date);
    if (!missed.length) return null;
    return {
      key: day,
      data: { studentId: student.id, date, periods: missed.map(p => p.periodNumber) },
      ...messages.attendanceAbsentPeriods({
        studentName,
        date,
        periods: missed.map(p => `Period ${p.periodNumber}${p.subjectName ? ` (${p.subjectName})` : ""}`),
        schoolName,
        today
      })
    };
  }
  return {
    key: day,
    data: { studentId: student.id, date },
    ...messages.attendanceAbsent({ studentName, date, schoolName, today })
  };
};

subscribe(ATTENDANCE_RECORDED, "communication.absenceAlerts", async payload => {
  if (!payload.absentStudentIds?.length) return;
  const ctx = { tenantId: payload.tenantId, role: "SYSTEM" };
  const tenant = await getTenant(payload.tenantId);
  /* Only news is alerted: a register for today or a few days back. A backfilled or imported
     register (or a correction weeks later) must not tell parents their child "was absent today". */
  const today = todayIn(tenant?.timezone ?? "UTC");
  const age = daysBetween(payload.date, today);
  if (age < 0 || age > env.absenceAlerts.maxAgeDays) return;
  /* The parents asked for the leave: no need to tell them the child is away */
  const onLeave = await studentLeaveService.excusedOn(
    ctx,
    payload.absentStudentIds,
    payload.date,
    payload.kind ?? "DAY"
  );
  const absentIds = payload.absentStudentIds.filter(id => !onLeave.has(id));

  for (const student of await studentService.findManyByIds(ctx, absentIds)) {
    const studentName = `${student.user?.firstName ?? ""} ${student.user?.lastName ?? ""}`.trim();
    const alert = await alertFor(ctx, payload, student, studentName, tenant?.name ?? "School", today);
    if (!alert || !(await claimOnce(alert.key))) continue;

    const { key: _key, data, ...message } = alert;
    await notificationService.notify(ctx, {
      userIds: await recipients.forStudents(ctx, [student.id], { students: false, parents: true }),
      type: "ATTENDANCE_ABSENT",
      ...message,
      data,
      channels: ["IN_APP", "SMS"]
    });
  }
});

/* Before this hour (school time) the day is not over: a run then covers the day before */
const EVENING_HOUR = 17;

const registerText = register =>
  `${register.section.name}: ${register.kind === "DAY" ? "daily register" : register.label}`;

/* Evening, every school: each teacher hears once (in-app) about the registers of the day
   they answer for that nobody took. Closed days send nothing. `date` picks the day. */
export const remindMissedRegisters = async ({ tenantId, date }) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const timeZone = (await getTenant(tenantId))?.timezone ?? "UTC";
  const today = todayIn(timeZone);
  const day = date ?? (hourIn(timeZone) >= EVENING_HOUR ? today : addDays(today, -1));
  const missed = await missingRegisterService.missedByTeacher(ctx, day);
  if (!missed) return { date: day, closed: true, sent: 0 };

  let sent = 0;
  for (const { teacher, registers } of missed) {
    const key = `missed-registers:${tenantId}:${day}:${teacher.teacherId}`;
    if (!(await claimOnce(key))) continue;
    try {
      await notificationService.notify(ctx, {
        userIds: [teacher.userId],
        type: "ATTENDANCE_MISSED",
        ...messages.registersMissed({ date: day, registers: registers.map(registerText) }),
        data: {
          date: day,
          registers: registers.map(r => ({ sectionId: r.section.id, kind: r.kind, periodNumber: r.periodNumber }))
        }
      });
      sent++;
    } catch (error) {
      await releaseClaim(key);
      throw error;
    }
  }
  return { date: day, sent };
};

export const missedRegistersJob = defineJob("communication.missedRegisters", remindMissedRegisters, { attempts: 2 });

/* 19:30 in each school's own time zone */
defineSchedule("communication.missedRegisters.evening", {
  job: missedRegistersJob,
  /* The school's own local time (AUD-089) */
  localTime: "19:30"
});
