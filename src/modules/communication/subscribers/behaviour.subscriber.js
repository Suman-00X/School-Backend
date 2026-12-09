import { subscribe } from "../../../common/events/events.js";
import { schoolFormat } from "../../../common/tenancy/tenant.service.js";
import {
  BEHAVIOUR_FOLLOW_UP_ASSIGNED,
  BEHAVIOUR_REMARK_ESCALATED,
  BEHAVIOUR_REMARK_RECORDED,
  REMARK_KIND_LABELS,
  REMARK_SEVERITY_LABELS,
  behaviourFollowUpService,
  behaviourRemarkService
} from "../../academics/behaviour-remarks/index.js";
import { sectionService } from "../../academics/sections/index.js";
import { accountService } from "../../users/accounts/index.js";
import { teacherService } from "../../users/teachers/index.js";
import { notificationService } from "../notifications/index.js";
import { recipients } from "../shared/services/recipients.service.js";
import { messages } from "../shared/templates/messages.js";

const studentName = (remark, fallback) => {
  const user = remark.student?.user;
  return user ? `${user.firstName} ${user.lastName}`.trim() : fallback;
};

/* A new behaviour remark -> the student and their parents (in-app); never a staff-only one */
subscribe(BEHAVIOUR_REMARK_RECORDED, "communication.behaviourRemark", async ({ tenantId, remarkId }) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const remark = await behaviourRemarkService.findById(ctx, remarkId);
  if (!remark || remark.staffOnly) return;
  await notificationService.notify(ctx, {
    userIds: await recipients.forStudents(ctx, [remark.studentId]),
    type: "MESSAGE",
    ...messages.behaviourRemark({
      format: await schoolFormat(tenantId),
      studentName: studentName(remark, "your child"),
      kind: remark.kind,
      kindLabel: REMARK_KIND_LABELS[remark.kind],
      categoryLabel: remark.category?.label ?? "Other",
      occurredOn: remark.occurredOn
    }),
    data: { remarkId, studentId: remark.studentId }
  });
});

/* A high or critical concern or incident -> the principal(s) and the section's class teacher
   (in-app), not whoever wrote it */
subscribe(BEHAVIOUR_REMARK_ESCALATED, "communication.behaviourEscalated", async ({ tenantId, remarkId }) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const remark = await behaviourRemarkService.findById(ctx, remarkId);
  if (!remark?.severity) return;
  const section = await sectionService.findById(ctx, remark.sectionId);
  const [principals, classTeachers] = await Promise.all([
    accountService.findByRoles(ctx, ["PRINCIPAL"]),
    teacherService.findActiveByIds(ctx, [section?.classTeacherId].filter(Boolean))
  ]);
  const userIds = [...new Set([...principals.map(u => u.id), ...classTeachers.map(t => t.userId)])].filter(
    id => id !== remark.recordedBy
  );
  if (!userIds.length) return;
  await notificationService.notify(ctx, {
    userIds,
    type: "MESSAGE",
    ...messages.behaviourEscalated({
      format: await schoolFormat(tenantId),
      studentName: studentName(remark, "a student"),
      sectionName: section ? `${section.class?.className}-${section.sectionName}` : "",
      kindLabel: REMARK_KIND_LABELS[remark.kind],
      severityLabel: REMARK_SEVERITY_LABELS[remark.severity],
      categoryLabel: remark.category?.label ?? "Other",
      occurredOn: remark.occurredOn
    }),
    data: { remarkId, studentId: remark.studentId, sectionId: remark.sectionId }
  });
});

/* A follow-up assigned to someone else -> them (in-app) */
subscribe(BEHAVIOUR_FOLLOW_UP_ASSIGNED, "communication.behaviourFollowUp", async ({ tenantId, followUpId }) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const followUp = await behaviourFollowUpService.findById(ctx, followUpId);
  if (!followUp || followUp.status !== "OPEN") return;
  await notificationService.notify(ctx, {
    userIds: [followUp.assignedTo],
    type: "MESSAGE",
    ...messages.behaviourFollowUpAssigned({
      format: await schoolFormat(tenantId),
      studentName: studentName(followUp, "a student"),
      actionType: followUp.actionType,
      dueDate: followUp.dueDate
    }),
    data: { followUpId, remarkId: followUp.remarkId, studentId: followUp.studentId }
  });
});
