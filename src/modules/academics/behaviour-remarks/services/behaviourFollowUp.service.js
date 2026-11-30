import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { ROLE_GROUPS } from "../../../../common/auth/roles.js";
import { publish } from "../../../../common/events/events.js";
import { forbidden, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { accountService } from "../../../users/accounts/index.js";
import { behaviourFollowUps, behaviourNotes } from "../models/behaviourFollowUp.schema.js";
import { behaviourFollowUpRepository, behaviourNoteRepository } from "../repositories/behaviourFollowUp.repository.js";
import { behaviourRemarkRepository } from "../repositories/behaviourRemark.repository.js";
import { behaviourRemarkService } from "./behaviourRemark.service.js";

export const BEHAVIOUR_FOLLOW_UP_ASSIGNED = "academics.behaviourFollowUp.assigned";

const PERSON = { columns: { id: true, firstName: true, lastName: true, role: true } };
const WITH = { assignee: PERSON, creator: PERSON, completer: PERSON };
const LIST_WITH = {
  ...WITH,
  student: {
    columns: { id: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  },
  remark: {
    columns: {
      id: true,
      kind: true,
      severity: true,
      occurredOn: true,
      sectionId: true,
      staffOnly: true,
      remark: true,
      recordedBy: true
    },
    with: { category: { columns: { id: true, label: true } } }
  }
};
const NOTE_WITH = { writer: PERSON };

/* Open first, the most overdue first, then the newest */
const ORDER = [
  sql`case when ${behaviourFollowUps.status} = 'OPEN' then 0 else 1 end`,
  sql`${behaviourFollowUps.dueDate} asc nulls last`,
  desc(behaviourFollowUps.createdAt)
];

/* The creator, the person it is assigned to, the remark's author, the principal or an admin */
const canChange = (ctx, followUp, remark) =>
  ROLE_GROUPS.MANAGEMENT.includes(ctx.role) ||
  [followUp.createdBy, followUp.assignedTo, remark?.recordedBy].includes(ctx.userId);

const view = (ctx, followUp, today, remark = followUp.remark) => ({
  ...followUp,
  overdue: followUp.status === "OPEN" && Boolean(followUp.dueDate) && followUp.dueDate < today,
  canChange: canChange(ctx, followUp, remark)
});

/* A member of staff (any employee account) */
const assertAssignee = async (ctx, userId) => {
  const [user] = await accountService.findManyByIds(ctx, [userId]);
  if (!user || !ROLE_GROUPS.ALL_EMPLOYEES.includes(user.role))
    throw unprocessable("assignedTo must be a member of staff or a teacher");
};

/* Year-scoped: the remark's year is the header's */
const assertInYear = (ctx, remark) => {
  if (remark.academicYearId !== ctx.academicYearId)
    throw unprocessable("This remark belongs to another academic year; switch to that year to change it");
};

/* Follow-ups the caller may read: of remarks they may read, plus those assigned to or set by them */
const readable = async ctx => {
  const where = await behaviourRemarkService.visibility(ctx);
  if (!where) return null;
  return or(
    eq(behaviourFollowUps.assignedTo, ctx.userId),
    eq(behaviourFollowUps.createdBy, ctx.userId),
    inArray(behaviourFollowUps.remarkId, behaviourRemarkRepository.idsWhere(ctx.tenantId, [where]))
  );
};

const loadForChange = async (ctx, followUpId) => {
  const where = await readable(ctx);
  const followUp = await behaviourFollowUpRepository.findOne(
    ctx.tenantId,
    [eq(behaviourFollowUps.id, followUpId), where].filter(Boolean),
    { with: { remark: { columns: { id: true, recordedBy: true, academicYearId: true, staffOnly: true } } } }
  );
  if (!followUp) throw notFound("Follow-up");
  if (!canChange(ctx, followUp, followUp.remark))
    throw forbidden(
      "Only the person it is assigned to, whoever set it, the remark's author, the principal or an admin can change this follow-up"
    );
  assertInYear(ctx, followUp.remark);
  return followUp;
};

const findOne = (ctx, followUpId) =>
  behaviourFollowUpRepository.findById(ctx.tenantId, followUpId, { with: LIST_WITH });

const filters = ({ mine, assignedTo, status, overdue, studentId, remarkId }, ctx, today) =>
  [
    mine && eq(behaviourFollowUps.assignedTo, ctx.userId),
    assignedTo && eq(behaviourFollowUps.assignedTo, assignedTo),
    status && eq(behaviourFollowUps.status, status),
    overdue && and(eq(behaviourFollowUps.status, "OPEN"), lt(behaviourFollowUps.dueDate, today)),
    studentId && eq(behaviourFollowUps.studentId, studentId),
    remarkId && eq(behaviourFollowUps.remarkId, remarkId)
  ].filter(Boolean);

export const behaviourFollowUpService = {
  /* The year's follow-ups (mine: assigned to the caller), open and overdue first */
  list: async (ctx, query) => {
    const today = await tenantToday(ctx.tenantId);
    const result = await behaviourFollowUpRepository.list(ctx.tenantId, {
      page: query.page,
      limit: query.limit,
      with: LIST_WITH,
      orderBy: ORDER,
      conditions: [
        eq(behaviourFollowUps.academicYearId, ctx.academicYearId),
        await readable(ctx),
        ...filters(query, ctx, today)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(f => view(ctx, f, today)) };
  },

  /* The entry with its follow-ups and staff notes (the staff detail view) */
  detail: async (ctx, remarkId) => {
    const remark = await behaviourRemarkService.getById(ctx, remarkId);
    const today = await tenantToday(ctx.tenantId);
    const [followUps, notes] = await Promise.all([
      behaviourFollowUpRepository.findMany(ctx.tenantId, {
        conditions: [eq(behaviourFollowUps.remarkId, remarkId)],
        with: WITH,
        orderBy: ORDER
      }),
      behaviourNoteRepository.findMany(ctx.tenantId, {
        conditions: [eq(behaviourNotes.remarkId, remarkId)],
        with: NOTE_WITH,
        orderBy: [asc(behaviourNotes.createdAt)]
      })
    ]);
    return {
      ...remark,
      followUps: followUps.map(f => view(ctx, f, today, remark)),
      notes: notes.map(n => ({
        ...n,
        canRemove: ROLE_GROUPS.MANAGEMENT.includes(ctx.role) || n.writtenBy === ctx.userId
      }))
    };
  },

  /* Anyone who may read the entry sets a follow-up; it is assigned to them unless they name
     someone. A staff-only entry's follow-ups stay with the staff. */
  create: async (ctx, remarkId, { actionType, note, assignedTo, dueDate, sharedWithFamily = false }) => {
    const remark = await behaviourRemarkService.loadVisible(ctx, remarkId);
    assertInYear(ctx, remark);
    if (sharedWithFamily && remark.staffOnly)
      throw unprocessable("This entry is staff-only, so its follow-ups can't be shared with the family");
    const assignee = assignedTo ?? ctx.userId;
    if (assignee !== ctx.userId) await assertAssignee(ctx, assignee);
    const created = await behaviourFollowUpRepository.create(ctx.tenantId, {
      academicYearId: remark.academicYearId,
      remarkId,
      studentId: remark.studentId,
      actionType,
      note: note || null,
      assignedTo: assignee,
      dueDate: dueDate ?? null,
      sharedWithFamily,
      createdBy: ctx.userId
    });
    if (assignee !== ctx.userId)
      await publish(BEHAVIOUR_FOLLOW_UP_ASSIGNED, { tenantId: ctx.tenantId, followUpId: created.id });
    return view(ctx, await findOne(ctx, created.id), await tenantToday(ctx.tenantId));
  },

  /* Details, reassignment, and the status: done or cancelled records who and when (with the
     outcome); reopening clears that */
  update: async (ctx, followUpId, data) => {
    const followUp = await loadForChange(ctx, followUpId);
    if (data.sharedWithFamily && followUp.remark.staffOnly)
      throw unprocessable("This entry is staff-only, so its follow-ups can't be shared with the family");
    if (data.assignedTo && data.assignedTo !== followUp.assignedTo) await assertAssignee(ctx, data.assignedTo);
    const changes = { ...data };
    if (data.note !== undefined) changes.note = data.note || null;
    if (data.outcome !== undefined) changes.outcome = data.outcome || null;
    if (data.status && data.status !== followUp.status)
      Object.assign(
        changes,
        data.status === "OPEN"
          ? { completedAt: null, completedBy: null }
          : { completedAt: new Date(), completedBy: ctx.userId }
      );
    await behaviourFollowUpRepository.update(ctx.tenantId, followUpId, changes);
    if (data.assignedTo && data.assignedTo !== followUp.assignedTo && data.assignedTo !== ctx.userId)
      await publish(BEHAVIOUR_FOLLOW_UP_ASSIGNED, { tenantId: ctx.tenantId, followUpId });
    return view(ctx, await findOne(ctx, followUpId), await tenantToday(ctx.tenantId), followUp.remark);
  },

  /* Active employees to assign follow-ups to (the picker) */
  assignees: async ctx =>
    (await accountService.findByRoles(ctx, ROLE_GROUPS.ALL_EMPLOYEES))
      .map(u => ({ id: u.id, firstName: u.firstName, lastName: u.lastName, role: u.role }))
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)),

  /* ---------- Staff notes on an entry (never shown to the family) ---------- */

  addNote: async (ctx, remarkId, { body }) => {
    const remark = await behaviourRemarkService.loadVisible(ctx, remarkId);
    assertInYear(ctx, remark);
    const created = await behaviourNoteRepository.create(ctx.tenantId, {
      academicYearId: remark.academicYearId,
      remarkId,
      body,
      writtenBy: ctx.userId
    });
    const note = await behaviourNoteRepository.findById(ctx.tenantId, created.id, { with: NOTE_WITH });
    return { ...note, canRemove: true };
  },

  /* The writer, the principal or an admin */
  removeNote: async (ctx, remarkId, noteId) => {
    const remark = await behaviourRemarkService.loadVisible(ctx, remarkId);
    const note = await behaviourNoteRepository.findOne(ctx.tenantId, [
      eq(behaviourNotes.id, noteId),
      eq(behaviourNotes.remarkId, remarkId)
    ]);
    if (!note) throw notFound("Note");
    if (!ROLE_GROUPS.MANAGEMENT.includes(ctx.role) && note.writtenBy !== ctx.userId)
      throw forbidden("Only the person who wrote this note, the principal or an admin can remove it");
    assertInYear(ctx, remark);
    await behaviourNoteRepository.softDelete(ctx.tenantId, noteId);
  },

  /* ---------- Portal: the follow-ups shared with the family, without notes or outcomes ---------- */

  sharedFor: async (ctx, remarkIds) => {
    if (!remarkIds.length) return new Map();
    const rows = await behaviourFollowUpRepository.findMany(ctx.tenantId, {
      conditions: [inArray(behaviourFollowUps.remarkId, remarkIds), eq(behaviourFollowUps.sharedWithFamily, true)],
      orderBy: ORDER
    });
    const byRemark = new Map();
    for (const f of rows) {
      if (!byRemark.has(f.remarkId)) byRemark.set(f.remarkId, []);
      byRemark
        .get(f.remarkId)
        .push({ id: f.id, actionType: f.actionType, dueDate: f.dueDate, status: f.status, completedAt: f.completedAt });
    }
    return byRemark;
  },

  /* For the notification subscriber */
  findById: (ctx, followUpId) => findOne(ctx, followUpId)
};
