import { desc, eq, gte, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { ROLE_GROUPS } from "../../../../common/auth/roles.js";
import { publish } from "../../../../common/events/events.js";
import { transaction } from "../../../../common/database/postgres.js";
import { forbidden, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { enrollmentService } from "../../enrollments/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import {
  ESCALATED_SEVERITIES,
  MAX_POINTS,
  NEGATIVE_KINDS,
  REMARK_KINDS
} from "../constants/behaviourRemark.constants.js";
import { behaviourFollowUps, behaviourNotes } from "../models/behaviourFollowUp.schema.js";
import { behaviourRemarks } from "../models/behaviourRemark.schema.js";
import { behaviourFollowUpRepository, behaviourNoteRepository } from "../repositories/behaviourFollowUp.repository.js";
import { behaviourRemarkRepository } from "../repositories/behaviourRemark.repository.js";
import { behaviourCategoryService } from "./behaviourCategory.service.js";

export const BEHAVIOUR_REMARK_RECORDED = "academics.behaviourRemark.recorded";
/* A high or critical concern or incident: the principal and the class teacher hear too */
export const BEHAVIOUR_REMARK_ESCALATED = "academics.behaviourRemark.escalated";

const PERSON = { columns: { id: true, firstName: true, lastName: true, role: true } };
const CATEGORY = { columns: { id: true, key: true, label: true, polarity: true, deactivatedAt: true } };
const WITH = {
  student: {
    columns: { id: true, admissionNumber: true, studentCode: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  },
  category: CATEGORY,
  recorder: PERSON,
  acknowledger: PERSON
};

const canChange = (ctx, remark) => ROLE_GROUPS.MANAGEMENT.includes(ctx.role) || remark.recordedBy === ctx.userId;

const view = (ctx, remark) => ({ ...remark, canEdit: canChange(ctx, remark) });

/* A teacher reads remarks recorded in the sections they teach, and the ones they wrote
   (null = no restriction) */
const visibility = async ctx => {
  const sectionIds = await teachingScope.sectionIds(ctx);
  if (sectionIds === null) return null;
  const mine = eq(behaviourRemarks.recordedBy, ctx.userId);
  return sectionIds.length ? or(inArray(behaviourRemarks.sectionId, sectionIds), mine) : mine;
};

/* What the student and the parents read: never a staff-only entry */
const FAMILY = eq(behaviourRemarks.staffOnly, false);

const filters = ({ studentId, sectionId, kind, severity, categoryId, staffOnly, from, to, unacknowledged }) =>
  [
    studentId && eq(behaviourRemarks.studentId, studentId),
    sectionId && eq(behaviourRemarks.sectionId, sectionId),
    kind && eq(behaviourRemarks.kind, kind),
    severity && eq(behaviourRemarks.severity, severity),
    categoryId && eq(behaviourRemarks.categoryId, categoryId),
    staffOnly !== undefined && eq(behaviourRemarks.staffOnly, staffOnly),
    from && gte(behaviourRemarks.occurredOn, from),
    to && lte(behaviourRemarks.occurredOn, to),
    /* Staff-only entries never wait for a parent */
    unacknowledged === true && isNull(behaviourRemarks.acknowledgedAt),
    unacknowledged === true && FAMILY,
    unacknowledged === false && isNotNull(behaviourRemarks.acknowledgedAt)
  ].filter(Boolean);

/* Newest first: the day it happened, then when it was written */
const ORDER = [desc(behaviourRemarks.occurredOn), desc(behaviourRemarks.createdAt)];

const listWhere = (ctx, conditions, { page, limit }) =>
  behaviourRemarkRepository.list(ctx.tenantId, { page, limit, with: WITH, orderBy: ORDER, conditions });

/* In the year, and not in the future */
const assertDate = async (ctx, occurredOn, year) => {
  if (occurredOn > (await tenantToday(ctx.tenantId))) throw unprocessable("occurredOn cannot be in the future");
  if (occurredOn < year.startDate || occurredOn > year.endDate)
    throw unprocessable(`occurredOn must be within ${year.yearName} (${year.startDate} to ${year.endDate})`);
};

/* +1: points are earned, -1: lost, 0: none (a note) */
const pointsSign = kind => (kind === "APPRECIATION" ? 1 : kind === "NOTE" ? 0 : -1);

/* Severity: required for a concern or an incident, never on the other kinds.
   Points: the category's default unless given, earned or lost by kind (D-88). */
const assertShape = ({ kind, severity, points }) => {
  if (NEGATIVE_KINDS.includes(kind) && !severity) throw unprocessable("Give the severity of a concern or an incident");
  if (!NEGATIVE_KINDS.includes(kind) && severity) throw unprocessable("Only a concern or an incident has a severity");
  const sign = pointsSign(kind);
  if (sign === 0 && points !== 0) throw unprocessable("A note carries no points");
  if (sign > 0 && points < 0) throw unprocessable(`Appreciation earns points: give 0 to ${MAX_POINTS}`);
  if (sign < 0 && points > 0) throw unprocessable(`A concern or an incident loses points: give 0 to -${MAX_POINTS}`);
};

const defaultPoints = (category, kind) => pointsSign(kind) * category.defaultPoints || 0;

const isEscalated = severity => ESCALATED_SEVERITIES.includes(severity);

const loadVisible = async (ctx, remarkId) => {
  const where = await visibility(ctx);
  const remark = await behaviourRemarkRepository.findOne(
    ctx.tenantId,
    [eq(behaviourRemarks.id, remarkId), where].filter(Boolean),
    { with: WITH }
  );
  if (!remark) throw notFound("Behaviour remark");
  return remark;
};

const loadForChange = async (ctx, remarkId) => {
  const remark = await loadVisible(ctx, remarkId);
  if (!canChange(ctx, remark))
    throw forbidden("Only the teacher who wrote this remark, the principal or an admin can change it");
  return remark;
};

const summaryOf = rows => {
  const counts = Object.fromEntries(REMARK_KINDS.map(kind => [kind, 0]));
  let unacknowledged = 0;
  let lastOn = null;
  let earned = 0;
  let lost = 0;
  for (const row of rows) {
    counts[row.kind] = row.count;
    unacknowledged += row.unacknowledged;
    earned += row.earned;
    lost += row.lost;
    if (row.lastOn && (!lastOn || row.lastOn > lastOn)) lastOn = row.lastOn;
  }
  return {
    counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    unacknowledged,
    lastOn,
    points: { net: earned - lost, earned, lost }
  };
};

/* Open follow-ups on each row of a page */
const withOpenFollowUps = async (ctx, rows) => {
  const open = await behaviourFollowUpRepository.openPerRemark(
    ctx.tenantId,
    rows.map(r => r.id)
  );
  return rows.map(r => ({ ...view(ctx, r), openFollowUps: open.get(r.id) ?? 0 }));
};

export const behaviourRemarkService = {
  /* Year-scoped (the X-Academic-Year-Id year). Teachers: their sections and their own remarks. */
  list: async (ctx, query) => {
    const where = await visibility(ctx);
    const result = await listWhere(
      ctx,
      [eq(behaviourRemarks.academicYearId, ctx.academicYearId), where, ...filters(query)].filter(Boolean),
      query
    );
    return { ...result, rows: await withOpenFollowUps(ctx, result.rows) };
  },

  /* A student's year in numbers, counting only what the caller may read */
  summary: async (ctx, studentId) => {
    const where = await visibility(ctx);
    const rows = await behaviourRemarkRepository.summary(
      ctx.tenantId,
      [
        eq(behaviourRemarks.academicYearId, ctx.academicYearId),
        eq(behaviourRemarks.studentId, studentId),
        where
      ].filter(Boolean)
    );
    return summaryOf(rows);
  },

  getById: async (ctx, remarkId) => view(ctx, await loadVisible(ctx, remarkId)),

  /* Recorded against the student's section in the year: they must be enrolled in it */
  create: async (
    ctx,
    { studentId, occurredOn, kind, severity, categoryId, points, staffOnly = false, remark, actionTaken }
  ) => {
    const year = ctx.academicYear;
    const enrollment = await enrollmentService.findForStudent(ctx, studentId, year.id);
    if (!enrollment) throw unprocessable(`The student is not enrolled in ${year.yearName}`);
    if (enrollment.status !== "ACTIVE") throw unprocessable("The student has left the school this year");
    await assertDate(ctx, occurredOn, year);
    const category = await behaviourCategoryService.forEntry(ctx, categoryId, kind);
    const shape = { kind, severity: severity ?? null, points: points ?? defaultPoints(category, kind) };
    assertShape(shape);
    const created = await behaviourRemarkRepository.create(ctx.tenantId, {
      academicYearId: year.id,
      studentId,
      sectionId: enrollment.sectionId,
      occurredOn,
      ...shape,
      categoryId,
      staffOnly,
      remark,
      actionTaken: actionTaken || null,
      recordedBy: ctx.userId
    });
    if (!staffOnly) await publish(BEHAVIOUR_REMARK_RECORDED, { tenantId: ctx.tenantId, remarkId: created.id });
    if (isEscalated(shape.severity))
      await publish(BEHAVIOUR_REMARK_ESCALATED, { tenantId: ctx.tenantId, remarkId: created.id });
    return behaviourRemarkService.getById(ctx, created.id);
  },

  /* A changed entry is shown to the parents again as not yet acknowledged. A new kind or
     category resets the points to its default unless they are given; a severity raised to
     high or critical tells the principal and the class teacher; an entry no longer staff-only
     tells the family. */
  update: async (ctx, remarkId, data) => {
    const remark = await loadForChange(ctx, remarkId);
    if (data.occurredOn) await assertDate(ctx, data.occurredOn, ctx.academicYear);
    if (remark.academicYearId !== ctx.academicYearId)
      throw unprocessable("This remark belongs to another academic year; switch to that year to change it");
    const kind = data.kind ?? remark.kind;
    const categoryId = data.categoryId ?? remark.categoryId;
    const category =
      categoryId !== remark.categoryId
        ? await behaviourCategoryService.forEntry(ctx, categoryId, kind)
        : await behaviourCategoryService.findById(ctx, categoryId);
    if (kind !== remark.kind && category) behaviourCategoryService.assertSuits(category, kind);
    const reshaped = kind !== remark.kind || categoryId !== remark.categoryId;
    const shape = {
      kind,
      /* Moving to appreciation or a note drops the severity */
      severity: NEGATIVE_KINDS.includes(kind)
        ? data.severity !== undefined
          ? data.severity
          : remark.severity
        : (data.severity ?? null),
      points: data.points ?? (reshaped && category ? defaultPoints(category, kind) : remark.points)
    };
    assertShape(shape);
    const changes = { ...data, ...shape, acknowledgedAt: null, acknowledgedBy: null };
    if (data.actionTaken !== undefined) changes.actionTaken = data.actionTaken || null;
    await behaviourRemarkRepository.update(ctx.tenantId, remarkId, changes);
    const staffOnly = data.staffOnly ?? remark.staffOnly;
    if (remark.staffOnly && !staffOnly) await publish(BEHAVIOUR_REMARK_RECORDED, { tenantId: ctx.tenantId, remarkId });
    if (isEscalated(shape.severity) && !isEscalated(remark.severity))
      await publish(BEHAVIOUR_REMARK_ESCALATED, { tenantId: ctx.tenantId, remarkId });
    return behaviourRemarkService.getById(ctx, remarkId);
  },

  /* With its follow-ups and staff notes */
  remove: async (ctx, remarkId) => {
    const remark = await loadForChange(ctx, remarkId);
    if (remark.academicYearId !== ctx.academicYearId)
      throw unprocessable("This remark belongs to another academic year; switch to that year to remove it");
    await transaction(async dbc => {
      await behaviourFollowUpRepository.softDeleteWhere(ctx.tenantId, [eq(behaviourFollowUps.remarkId, remarkId)], {
        dbc
      });
      await behaviourNoteRepository.softDeleteWhere(ctx.tenantId, [eq(behaviourNotes.remarkId, remarkId)], { dbc });
      await behaviourRemarkRepository.softDelete(ctx.tenantId, remarkId, { dbc });
    });
  },

  /* ---------- Portal (callers check that the student is theirs): never staff-only ---------- */

  forStudent: (ctx, studentId, query) =>
    listWhere(
      ctx,
      [
        eq(behaviourRemarks.academicYearId, ctx.academicYearId),
        eq(behaviourRemarks.studentId, studentId),
        FAMILY,
        ...filters(query)
      ],
      query
    ),

  summaryForStudent: async (ctx, studentId) =>
    summaryOf(
      await behaviourRemarkRepository.summary(ctx.tenantId, [
        eq(behaviourRemarks.academicYearId, ctx.academicYearId),
        eq(behaviourRemarks.studentId, studentId),
        FAMILY
      ])
    ),

  /* A parent's signature on the entry; repeating it keeps the first */
  acknowledge: async (ctx, studentId, remarkId) => {
    const remark = await behaviourRemarkRepository.findOne(ctx.tenantId, [
      eq(behaviourRemarks.id, remarkId),
      eq(behaviourRemarks.studentId, studentId),
      FAMILY
    ]);
    if (!remark) throw notFound("Behaviour remark");
    if (!remark.acknowledgedAt)
      await behaviourRemarkRepository.update(
        ctx.tenantId,
        remarkId,
        { acknowledgedAt: new Date(), acknowledgedBy: ctx.userId },
        {
          conditions: [isNull(behaviourRemarks.acknowledgedAt)]
        }
      );
    const row = await behaviourRemarkRepository.findById(ctx.tenantId, remarkId, { with: WITH });
    return { remark: row, already: Boolean(remark.acknowledgedAt) };
  },

  /* ---------- For follow-ups, notes and trends ---------- */

  /* The caller's read condition on remarks (null = all) */
  visibility,

  /* A remark the caller may read (404 otherwise) */
  loadVisible,

  /* For the notification subscriber */
  findById: (ctx, remarkId) =>
    behaviourRemarkRepository.findOne(ctx.tenantId, [eq(behaviourRemarks.id, remarkId)], { with: WITH })
};
