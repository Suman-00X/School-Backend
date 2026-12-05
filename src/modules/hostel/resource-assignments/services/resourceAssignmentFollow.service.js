/* Resource assignments following their student's bed (inside the caller's transaction): new
   allocation dates, transfers and their undo, leavers, the year-end roll-over */
import { eq, isNull, or } from "drizzle-orm";
import { AppError } from "../../../../common/http/errors.js";
import { addDays, maxDate } from "../../../../common/utils/date.util.js";
import { residents } from "../../shared/services/residents.service.js";
import { coversDay, earlierEnd, notEnded } from "../../shared/utils/dateRange.util.js";
import { resourceLabel } from "../../shared/utils/hostel.util.js";
import { hostelResourceAssignments as assignments } from "../models/hostelResourceAssignment.schema.js";
import { hostelResourceAssignmentRepository as repository } from "../repositories/hostelResourceAssignment.repository.js";
import {
  ending,
  isActive,
  problemWith,
  reopened,
  resourceColumns,
  resourceService
} from "./resourceAssignmentRules.service.js";

export const resourceAssignmentFollow = {
  /* For other submodules (inside the caller's transaction, which holds the allocation lock) */

  /* Resources tied to a bed follow its new dates: those that started or ended with the bed move
     with it, the others are clipped to it, and any left with no days are cancelled. Growing
     ones are checked against overlaps and capacity again. -> [{ assignment, resource, change }] */
  followAllocation: async (ctx, before, after, { dbc, reason = "BED_ENDED" }) => {
    const tied = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [eq(assignments.allocationId, before.id), isActive]
    });
    if (!tied.length) return [];
    const locked = await resourceService.lockForUpdate(
      ctx,
      tied.map(row => row.resourceId),
      { dbc }
    );
    const resources = new Map(locked.map(resource => [resource.id, resource]));
    const changes = [];

    for (const row of tied) {
      const resource = resources.get(row.resourceId);
      const fromDate = row.fromDate === before.fromDate ? after.fromDate : maxDate(row.fromDate, after.fromDate);
      const toDate = row.toDate === before.toDate ? after.toDate : earlierEnd(row.toDate, after.toDate);

      if (after.status === "CANCELLED" || (toDate !== null && toDate < fromDate)) {
        await repository.update(ctx.tenantId, row.id, { status: "CANCELLED", ...ending(ctx, reason) }, { dbc });
        changes.push({ assignment: row, resource, change: "CANCELLED" });
        continue;
      }
      if (fromDate === row.fromDate && toDate === row.toDate) continue;

      const grows = fromDate < row.fromDate || (row.toDate !== null && (toDate === null || toDate > row.toDate));
      const shortens = toDate !== null && (row.toDate === null || toDate < row.toDate);
      if (grows && resource) {
        const student = await residents.load(ctx, row.studentId);
        const problem = await problemWith(
          ctx,
          { resource, student, range: { fromDate, toDate }, exceptIds: [row.id] },
          { dbc }
        );
        if (problem) {
          throw new AppError(
            problem.status,
            problem.code,
            `${problem.message}, so it cannot follow the bed's new dates; shorten or release it first`
          );
        }
      }
      await repository.update(
        ctx.tenantId,
        row.id,
        { fromDate, toDate, ...(shortens ? ending(ctx, reason) : grows ? reopened : {}) },
        { dbc }
      );
      changes.push({ assignment: { ...row, fromDate, toDate }, resource, change: shortens ? "ENDED" : "CHANGED" });
    }
    return changes;
  },

  /* A transfer: hostel-wide resources of the new bed's hostel continue on the new allocation from
     the move (split when they started earlier); everything else ends with the old bed */
  moveWithAllocation: async (ctx, before, ended, created, { dbc }) => {
    const tied = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [eq(assignments.allocationId, before.id), isActive],
      with: { resource: resourceColumns }
    });
    const movesOn = created.fromDate;
    for (const row of tied) {
      const continues =
        row.resource.roomId === null &&
        row.resource.hostelId === created.hostelId &&
        (row.toDate === null || row.toDate >= movesOn);
      if (!continues) continue;
      if (row.fromDate >= movesOn) {
        await repository.update(ctx.tenantId, row.id, { allocationId: created.id }, { dbc });
        continue;
      }
      await repository.update(
        ctx.tenantId,
        row.id,
        { toDate: addDays(movesOn, -1), ...ending(ctx, "TRANSFERRED") },
        { dbc }
      );
      await repository.create(
        ctx.tenantId,
        {
          resourceId: row.resourceId,
          studentId: row.studentId,
          hostelId: row.hostelId,
          allocationId: created.id,
          planType: row.planType,
          fromDate: movesOn,
          toDate: row.toDate,
          previousAssignmentId: row.id,
          assignedBy: ctx.userId,
          notes: row.notes
        },
        { dbc }
      );
    }
    return resourceAssignmentFollow.followAllocation(ctx, before, ended, { dbc });
  },

  /* A transfer undone: its booking (`cancelled`) is withdrawn and the old allocation runs on
     again (`previous` as it was, `restored` as it is now). Call after both are saved and before
     the booking's own resources are cancelled.
     - On the booking: pieces split off by the transfer rejoin the assignment they continued, and
       hostel-wide resources of the old bed's hostel are tied to the old bed again.
     - On the old bed: what ended (or was cancelled) with it runs on with it again, when the
       resource still has room. -> [{ assignmentId, resource, reason }] that could not come back */
  undoTransfer: async (ctx, { previous, restored, cancelled }, { dbc }) => {
    const onBooking = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [eq(assignments.allocationId, cancelled.id), isActive],
      with: { resource: resourceColumns }
    });
    for (const row of onBooking) {
      const split =
        row.previousAssignmentId &&
        (await repository.findOne(
          ctx.tenantId,
          [
            eq(assignments.id, row.previousAssignmentId),
            eq(assignments.allocationId, previous.id),
            eq(assignments.endReason, "TRANSFERRED"),
            isActive
          ],
          { dbc }
        ));
      if (split) {
        /* Cancel the piece first: the two must not hold the resource on the same day */
        await repository.update(ctx.tenantId, row.id, { status: "CANCELLED", ...ending(ctx, "CANCELLED") }, { dbc });
        await repository.update(ctx.tenantId, split.id, { toDate: row.toDate, ...reopened }, { dbc });
      } else if (row.resource.roomId === null && row.resource.hostelId === previous.hostelId) {
        await repository.update(ctx.tenantId, row.id, { allocationId: previous.id }, { dbc });
      }
    }

    const endedWithBed = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [
        eq(assignments.allocationId, previous.id),
        eq(assignments.endReason, "BED_ENDED"),
        ...(previous.status === "CANCELLED"
          ? [eq(assignments.status, "CANCELLED")]
          : [isActive, eq(assignments.toDate, previous.toDate)])
      ]
    });
    if (!endedWithBed.length) return [];
    const locked = await resourceService.lockForUpdate(
      ctx,
      endedWithBed.map(row => row.resourceId),
      { dbc }
    );
    const resources = new Map(locked.map(resource => [resource.id, resource]));
    const student = await residents.load(ctx, previous.studentId);
    const notRestored = [];

    for (const row of endedWithBed) {
      const resource = resources.get(row.resourceId);
      const entry = { assignmentId: row.id, resource: resource && { id: resource.id, name: resourceLabel(resource) } };
      /* A cancelled one keeps its own dates (within the bed's); an ended one runs to the bed's end */
      const range = {
        fromDate: row.fromDate,
        toDate: previous.status === "CANCELLED" ? earlierEnd(row.toDate, restored.toDate) : restored.toDate
      };
      let reason = null;
      if (!resource) reason = "The resource no longer exists";
      else if (resource.status !== "AVAILABLE") reason = `${resourceLabel(resource)} is out of service`;
      else if (range.toDate !== null && range.toDate < range.fromDate) reason = "It falls outside the bed's dates";
      else reason = (await problemWith(ctx, { resource, student, range, exceptIds: [row.id] }, { dbc }))?.message;
      if (reason) {
        notRestored.push({ ...entry, reason });
        continue;
      }
      await repository.update(ctx.tenantId, row.id, { ...range, status: "ACTIVE", ...reopened }, { dbc });
    }
    return notRestored;
  },

  /* A leaver: every current assignment ends on `day`, every upcoming one is cancelled
     -> [{ assignment, resource, change }] */
  endForStudent: async (ctx, studentId, day, { dbc, reason }) => {
    const rows = await repository.lockManyForUpdate(
      ctx.tenantId,
      [eq(assignments.studentId, studentId), notEnded(assignments, day)],
      { dbc }
    );
    const changes = [];
    for (const row of rows) {
      if (row.fromDate > day) {
        await repository.update(ctx.tenantId, row.id, { status: "CANCELLED", ...ending(ctx, reason) }, { dbc });
        changes.push({ assignment: row, change: "CANCELLED" });
      } else if (row.toDate === null || row.toDate > day) {
        await repository.update(ctx.tenantId, row.id, { toDate: day, ...ending(ctx, reason) }, { dbc });
        changes.push({ assignment: { ...row, toDate: day }, change: "ENDED" });
      }
    }
    const resources = await resourceService.findManyByIds(
      ctx,
      changes.map(change => change.assignment.resourceId),
      { dbc }
    );
    return changes.map(change => ({ ...change, resource: resources.find(r => r.id === change.assignment.resourceId) }));
  },

  /* Year-end roll-over of one resident: their assignments (tied to the old bed, or standalone)
     that run to the old year's end continue for `range`, tied to the new bed when they were
     tied before. Problems skip one resource, not the resident. -> { continued, skipped } */
  continueForRollover: async (ctx, { student, previous, next, lastDay, range }, { dbc }) => {
    const rows = await repository.findMany(ctx.tenantId, {
      dbc,
      conditions: [
        eq(assignments.studentId, student.id),
        isActive,
        coversDay(assignments, lastDay),
        or(eq(assignments.allocationId, previous.id), isNull(assignments.allocationId))
      ]
    });
    const locked = await resourceService.lockForUpdate(
      ctx,
      rows.map(row => row.resourceId),
      { dbc }
    );
    const resources = new Map(locked.map(resource => [resource.id, resource]));
    const continued = [];
    const skipped = [];

    for (const row of rows) {
      const resource = resources.get(row.resourceId);
      const entry = { assignmentId: row.id, resource: resource && { id: resource.id, name: resourceLabel(resource) } };
      if (row.toDate === null) {
        skipped.push({ ...entry, reason: "It has no end date, so it already continues" });
        continue;
      }
      if (!resource) {
        skipped.push({ ...entry, reason: "The resource no longer exists" });
        continue;
      }
      if (resource.status !== "AVAILABLE") {
        skipped.push({ ...entry, reason: `${resourceLabel(resource)} is out of service` });
        continue;
      }
      const problem = await problemWith(ctx, { resource, student, range }, { dbc });
      if (problem) {
        skipped.push({ ...entry, reason: problem.message });
        continue;
      }
      const created = await repository.create(
        ctx.tenantId,
        {
          resourceId: resource.id,
          studentId: student.id,
          hostelId: resource.hostelId,
          allocationId: row.allocationId ? next.id : null,
          planType: row.planType,
          ...range,
          previousAssignmentId: row.id,
          assignedBy: ctx.userId,
          notes: row.notes
        },
        { dbc }
      );
      continued.push({ ...entry, newAssignmentId: created.id });
    }
    return { continued, skipped };
  }
};
