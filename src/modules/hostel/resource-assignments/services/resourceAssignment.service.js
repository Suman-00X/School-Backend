import { and, eq, inArray } from "drizzle-orm";
import { db, transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { maxDate } from "../../../../common/utils/date.util.js";
import { allocationService } from "../../allocations/index.js";
import { PLAN_TYPES } from "../../shared/constants/hostel.constants.js";
import { residents } from "../../shared/services/residents.service.js";
import {
  coversDay,
  guardOverlaps,
  notEnded,
  overlapsRange,
  peakUsage,
  phaseCondition
} from "../../shared/utils/dateRange.util.js";
import { resourceLabel } from "../../shared/utils/hostel.util.js";
import { hostelResourceAssignments as assignments } from "../models/hostelResourceAssignment.schema.js";
import { hostelResourceAssignmentRepository as repository } from "../repositories/hostelResourceAssignment.repository.js";
import { resourceAssignmentFollow } from "./resourceAssignmentFollow.service.js";
import {
  appendNote,
  assertWithinAllocation,
  ending,
  isActive,
  lockResource,
  present,
  presentDetailed,
  problemWith,
  reopened,
  resourceColumns,
  today,
  withDetails
} from "./resourceAssignmentRules.service.js";

export const resourceAssignmentService = {
  list: async (ctx, { page, limit, resourceId, studentId, allocationId, hostelId, phase, activeOn }) => {
    const day = await today(ctx);
    const result = await repository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        resourceId && eq(assignments.resourceId, resourceId),
        studentId && eq(assignments.studentId, studentId),
        allocationId && eq(assignments.allocationId, allocationId),
        hostelId && eq(assignments.hostelId, hostelId),
        phase && phaseCondition(assignments, phase, day),
        activeOn && isActive,
        activeOn && coversDay(assignments, activeOn)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(row => presentDetailed(row, day)) };
  },

  getById: async (ctx, assignmentId) => {
    const row = await repository.findById(ctx.tenantId, assignmentId, { with: withDetails });
    if (!row) throw notFound("Resource assignment");
    return presentDetailed(row, await today(ctx));
  },

  /* Tied to a bed (allocationId): within the allocation's dates, which are also the default,
     and only for a resource of that hostel (and that room, for room resources).
     Standalone: hostel-wide resources only, for a current student, from today by default.
     Locks: allocation, then resource (the order every hostel transaction uses). */
  create: async (ctx, { resourceId, studentId, allocationId, fromDate, toDate, notes }) => {
    const day = await today(ctx);
    const student = await residents.load(ctx, studentId);

    const id = await guardOverlaps(() =>
      transaction(async tx => {
        const allocation = allocationId ? await allocationService.lockForUpdate(ctx, allocationId, { dbc: tx }) : null;
        if (allocationId) {
          if (!allocation) throw unprocessable("allocationId does not refer to an existing allocation");
          if (allocation.studentId !== studentId)
            throw unprocessable(`allocationId is not ${student.name}'s allocation`);
          if (allocation.status === "CANCELLED") throw unprocessable("The allocation is cancelled");
        }
        const resource = await lockResource(ctx, resourceId, { dbc: tx });
        if (!resource) throw unprocessable("resourceId does not refer to an existing resource");
        const label = resourceLabel(resource);
        if (resource.status !== "AVAILABLE") throw unprocessable(`${label} is out of service`);

        let range;
        if (allocation) {
          if (resource.hostelId !== allocation.hostelId)
            throw unprocessable(`${label} is in another hostel than the bed`);
          if (resource.roomId && resource.roomId !== allocation.roomId) {
            throw unprocessable(`${label} is in another room; only residents of that room can have it`);
          }
          range = {
            fromDate: fromDate ?? maxDate(day, allocation.fromDate),
            toDate: toDate === undefined ? allocation.toDate : toDate
          };
          if (range.toDate && range.toDate < range.fromDate) {
            throw unprocessable(`toDate cannot be before fromDate (${range.fromDate})`);
          }
          assertWithinAllocation(range, allocation);
        } else {
          if (resource.roomId) {
            throw unprocessable(`${label} belongs to a room; assign it with the resident's allocationId`);
          }
          await residents.assertCurrent(ctx, student);
          range = { fromDate: fromDate ?? day, toDate: toDate ?? null };
          if (range.toDate && range.toDate < range.fromDate) {
            throw unprocessable(`toDate cannot be before fromDate (${range.fromDate})`);
          }
        }

        const problem = await problemWith(ctx, { resource, student, range }, { dbc: tx });
        if (problem) throw problem;

        const created = await repository.create(
          ctx.tenantId,
          {
            resourceId,
            studentId,
            hostelId: resource.hostelId,
            allocationId: allocation?.id ?? null,
            planType: PLAN_TYPES.includes(resource.resourceType) ? resource.resourceType : null,
            ...range,
            assignedBy: ctx.userId,
            notes
          },
          { dbc: tx }
        );
        return created.id;
      })
    );
    return resourceAssignmentService.getById(ctx, id);
  },

  /* Notes, and extending or shortening; overlaps and capacity are checked again */
  update: async (ctx, assignmentId, { fromDate, toDate, notes }) => {
    const day = await today(ctx);
    const peek = await repository.findById(ctx.tenantId, assignmentId);
    if (!peek) throw notFound("Resource assignment");

    await guardOverlaps(() =>
      transaction(async tx => {
        const allocation = peek.allocationId
          ? await allocationService.lockForUpdate(ctx, peek.allocationId, { dbc: tx })
          : null;
        const resource = await lockResource(ctx, peek.resourceId, { dbc: tx });
        const current = await repository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
        if (!current) throw notFound("Resource assignment");
        const next = {
          fromDate: fromDate ?? current.fromDate,
          toDate: toDate === undefined ? current.toDate : toDate
        };
        const datesChange = next.fromDate !== current.fromDate || next.toDate !== current.toDate;

        if (datesChange) {
          if (current.status === "CANCELLED") throw conflict("This assignment is cancelled; make a new one instead");
          if (!resource) throw unprocessable("The resource no longer exists");
          if (next.fromDate !== current.fromDate && current.fromDate < day) {
            throw unprocessable(`This assignment started on ${current.fromDate}; its start date can no longer change`);
          }
          if (next.toDate && next.toDate < next.fromDate) {
            throw unprocessable(`toDate cannot be before fromDate (${next.fromDate})`);
          }
          if (allocation) assertWithinAllocation(next, allocation);
          const student = await residents.load(ctx, current.studentId);
          const problem = await problemWith(
            ctx,
            { resource, student, range: next, exceptIds: [current.id] },
            { dbc: tx }
          );
          if (problem) throw problem;
        }
        await repository.update(
          ctx.tenantId,
          assignmentId,
          { ...next, ...(datesChange && reopened), ...(notes !== undefined && { notes }) },
          { dbc: tx }
        );
      })
    );
    return resourceAssignmentService.getById(ctx, assignmentId);
  },

  /* The student hands it back on releasedOn (default today; a later date plans it) */
  release: async (ctx, assignmentId, { releasedOn, notes }) => {
    const day = await today(ctx);
    const leavesOn = releasedOn ?? day;
    await transaction(async tx => {
      const current = await repository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
      if (!current) throw notFound("Resource assignment");
      if (current.status === "CANCELLED") throw conflict("This assignment was cancelled; there is nothing to release");
      if (current.endReason) throw conflict(`This assignment already ended on ${current.toDate}`);
      if (current.fromDate > day) {
        throw unprocessable(`This assignment starts on ${current.fromDate}; cancel it instead of releasing`);
      }
      if (leavesOn < current.fromDate) {
        throw unprocessable(`releasedOn cannot be before the assignment's start (${current.fromDate})`);
      }
      if (current.toDate && leavesOn > current.toDate) {
        throw unprocessable(`releasedOn cannot be after the assignment's end (${current.toDate}); extend it first`);
      }
      await repository.update(
        ctx.tenantId,
        assignmentId,
        { toDate: leavesOn, ...ending(ctx, "RELEASED"), notes: appendNote(current.notes, notes) },
        { dbc: tx }
      );
    });
    return resourceAssignmentService.getById(ctx, assignmentId);
  },

  cancel: async (ctx, assignmentId, { reason }) => {
    const day = await today(ctx);
    await transaction(async tx => {
      const current = await repository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
      if (!current) throw notFound("Resource assignment");
      if (current.status === "CANCELLED") throw conflict("This assignment is already cancelled");
      if (current.fromDate < day) {
        throw unprocessable(`This assignment started on ${current.fromDate}; release it instead of cancelling`);
      }
      await repository.update(
        ctx.tenantId,
        assignmentId,
        { status: "CANCELLED", ...ending(ctx, "CANCELLED"), notes: appendNote(current.notes, reason) },
        { dbc: tx }
      );
    });
    return resourceAssignmentService.getById(ctx, assignmentId);
  },

  /* For other submodules: following the bed (resourceAssignmentFollow.service.js) */
  ...resourceAssignmentFollow,

  /* Holders per resource on one day -> Map(resourceId -> count) */
  holdersOn: async (ctx, resourceIds, day) => {
    const counts = new Map();
    if (!resourceIds.length) return counts;
    const rows = await repository.findMany(ctx.tenantId, {
      conditions: [inArray(assignments.resourceId, resourceIds), isActive, coversDay(assignments, day)]
    });
    for (const row of rows) counts.set(row.resourceId, (counts.get(row.resourceId) ?? 0) + 1);
    return counts;
  },

  /* The most holders of a resource on any day from `day` on */
  peakFrom: async (ctx, resourceId, day, { dbc = db } = {}) => {
    const rows = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [eq(assignments.resourceId, resourceId), isActive, overlapsRange(assignments, day, null)]
    });
    return peakUsage(rows, day, null);
  },

  /* Current and upcoming assignments of these resources */
  notEndedFor: async (ctx, { resourceIds }, { dbc = db } = {}) =>
    resourceIds.length
      ? repository.findMany(ctx.tenantId, {
          dbc,
          conditions: [inArray(assignments.resourceId, resourceIds), notEnded(assignments, await today(ctx))]
        })
      : [],

  /* Current and upcoming resources of these students (self-service) */
  notEndedForStudents: async (ctx, studentIds) => {
    if (!studentIds.length) return [];
    const day = await today(ctx);
    const rows = await repository.findMany(ctx.tenantId, {
      conditions: [and(inArray(assignments.studentId, studentIds), notEnded(assignments, day))],
      orderBy: [assignments.fromDate, assignments.createdAt],
      with: { resource: resourceColumns }
    });
    return rows.map(row => present(row, day));
  }
};
