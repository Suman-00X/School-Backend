import { eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { resourceAssignmentService } from "../../resource-assignments/index.js";
import { residents } from "../../shared/services/residents.service.js";
import { coversDay, guardOverlaps, overlapsRange, phaseCondition } from "../../shared/utils/dateRange.util.js";
import { roomLabel } from "../../shared/utils/hostel.util.js";
import { hostelAllocations as allocations } from "../models/hostelAllocation.schema.js";
import { hostelAllocationRepository } from "../repositories/hostelAllocation.repository.js";
import {
  allocationQueries,
  isActive,
  present,
  studentColumns,
  today,
  withDetails
} from "./allocationQueries.service.js";
import { assertCanRestore, assertStudentFree, lockRooms, pickBed, transferredFrom } from "./allocationRules.service.js";

/* A student's hostel stay changed (finance re-prices their unpaid hostel invoices) */
export const HOSTEL_STAY_CHANGED = "hostel.allocations.changed";
const announce = async (ctx, allocation) => {
  await publish(HOSTEL_STAY_CHANGED, { tenantId: ctx.tenantId, studentId: allocation.studentId });
  return allocation;
};

/* What ended an allocation, for messages */
const ENDED_BY = {
  VACATED: on => `was already vacated on ${on}`,
  TRANSFERRED: on => `already ended on ${on} with a transfer`,
  LEFT_SCHOOL: on => `already ended on ${on} when the student left the school`
};

const appendNote = (existing, note) => (note ? (existing ? `${existing}\n${note}` : note) : undefined);

const ending = (ctx, reason) => ({ endReason: reason, endedAt: new Date(), endedBy: ctx.userId ?? null });

export const allocationService = {
  /* Filters: phase (as of today), activeOn (one day), fromDate/toDate (overlapping a range) */
  list: async (ctx, { page, limit, hostelId, roomId, studentId, phase, activeOn, fromDate, toDate }) => {
    const day = await today(ctx);
    const result = await hostelAllocationRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        hostelId && eq(allocations.hostelId, hostelId),
        roomId && eq(allocations.roomId, roomId),
        studentId && eq(allocations.studentId, studentId),
        phase && phaseCondition(allocations, phase, day),
        activeOn && isActive,
        activeOn && coversDay(allocations, activeOn),
        fromDate && isActive,
        fromDate && overlapsRange(allocations, fromDate, toDate)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(row => present(row, day)) };
  },

  getById: async (ctx, allocationId, { dbc } = {}) => {
    const allocation = await hostelAllocationRepository.findById(ctx.tenantId, allocationId, {
      dbc,
      with: withDetails
    });
    if (!allocation) throw notFound("Allocation");
    return present(allocation, await today(ctx));
  },

  /* A bed for a current student from fromDate (default today) to toDate (open-ended when omitted).
     Future dates pre-book a bed (next year's room in March). The room is locked while its beds
     are checked, so two requests for one bed cannot both succeed; the exclusion constraints
     refuse any overlap that got past the checks. */
  create: async (ctx, { studentId, roomId, bedNumber, fromDate, toDate = null, notes }) => {
    const range = { fromDate: fromDate ?? (await today(ctx)), toDate };
    if (toDate && toDate < range.fromDate) throw unprocessable(`toDate cannot be before fromDate (${range.fromDate})`);
    const student = await residents.load(ctx, studentId);
    await residents.assertCurrent(ctx, student);

    const id = await guardOverlaps(() =>
      transaction(async tx => {
        const target = (await lockRooms(ctx, [roomId], { dbc: tx })).get(roomId);
        if (!target) throw unprocessable("roomId does not refer to an existing room");
        await assertStudentFree(ctx, student, range, { dbc: tx });
        const bed = await pickBed(ctx, { ...target, student, bedNumber, range }, { dbc: tx });

        const created = await hostelAllocationRepository.create(
          ctx.tenantId,
          {
            studentId,
            hostelId: target.hostel.id,
            roomId,
            bedNumber: bed,
            ...range,
            source: "DIRECT",
            allocatedBy: ctx.userId,
            notes
          },
          { dbc: tx }
        );
        return created.id;
      })
    );
    return announce(ctx, await allocationService.getById(ctx, id));
  },

  /* Notes, and extending or shortening the stay. The start can move only before it starts.
     Overlaps are checked again for the new range; resources tied to the bed follow it. */
  update: async (ctx, allocationId, { fromDate, toDate, notes }) => {
    const day = await today(ctx);
    await guardOverlaps(() =>
      transaction(async tx => {
        const current = await hostelAllocationRepository.lockForUpdate(ctx.tenantId, allocationId, { dbc: tx });
        if (!current) throw notFound("Allocation");
        const next = {
          fromDate: fromDate ?? current.fromDate,
          toDate: toDate === undefined ? current.toDate : toDate
        };
        const datesChange = next.fromDate !== current.fromDate || next.toDate !== current.toDate;

        if (datesChange) {
          if (current.status === "CANCELLED") throw conflict("This allocation is cancelled; book a new one instead");
          if (next.fromDate !== current.fromDate && current.fromDate < day) {
            throw unprocessable(`This allocation started on ${current.fromDate}; its start date can no longer change`);
          }
          if (next.toDate && next.toDate < next.fromDate) {
            throw unprocessable(`toDate cannot be before fromDate (${next.fromDate})`);
          }
          const target = (await lockRooms(ctx, [current.roomId], { dbc: tx })).get(current.roomId);
          if (!target) throw unprocessable("The allocation's room no longer exists");
          const student = await residents.load(ctx, current.studentId);
          await assertStudentFree(ctx, student, next, { dbc: tx, exceptIds: [current.id] });
          await pickBed(
            ctx,
            {
              ...target,
              student,
              bedNumber: current.bedNumber,
              range: next,
              continuing: true,
              exceptIds: [current.id]
            },
            { dbc: tx }
          );
        }
        const updated = await hostelAllocationRepository.update(
          ctx.tenantId,
          allocationId,
          {
            ...next,
            /* A plain date change: no longer ended by an action */
            ...(datesChange && { endReason: null, endedAt: null, endedBy: null }),
            ...(notes !== undefined && { notes })
          },
          { dbc: tx }
        );
        if (datesChange) await resourceAssignmentService.followAllocation(ctx, current, updated, { dbc: tx });
      })
    );
    return announce(ctx, await allocationService.getById(ctx, allocationId));
  },

  /* The student moves out on vacatedOn (default today; a later date plans the move-out).
     The row stays as history; resources tied to the bed end with it. */
  vacate: async (ctx, allocationId, { vacatedOn, notes }) => {
    const day = await today(ctx);
    const leavesOn = vacatedOn ?? day;
    await transaction(async tx => {
      const current = await hostelAllocationRepository.lockForUpdate(ctx.tenantId, allocationId, { dbc: tx });
      if (!current) throw notFound("Allocation");
      if (current.status === "CANCELLED") throw conflict("This allocation was cancelled; there is nothing to vacate");
      if (current.endReason) throw conflict(`This allocation ${ENDED_BY[current.endReason](current.toDate)}`);
      if (current.fromDate > day) {
        throw unprocessable(`This allocation starts on ${current.fromDate}; cancel it instead of vacating`);
      }
      if (leavesOn < current.fromDate) {
        throw unprocessable(`vacatedOn cannot be before the allocation's start (${current.fromDate})`);
      }
      if (current.toDate && leavesOn > current.toDate) {
        throw unprocessable(`vacatedOn cannot be after the allocation's end (${current.toDate}); extend it first`);
      }
      const updated = await hostelAllocationRepository.update(
        ctx.tenantId,
        allocationId,
        { toDate: leavesOn, ...ending(ctx, "VACATED"), notes: appendNote(current.notes, notes) },
        { dbc: tx }
      );
      await resourceAssignmentService.followAllocation(ctx, current, updated, { dbc: tx });
    });
    return announce(ctx, await allocationService.getById(ctx, allocationId));
  },

  /* A booking that has not started (today at the earliest) is withdrawn; its resources too.
     A booking made by a transfer gives back the bed the student moved from (restorePrevious,
     default true): the old allocation runs on to this booking's end, with the resources that
     moved or ended with it (see resourceAssignmentService.undoTransfer). When that bed cannot
     be given back (booked by someone else since, room closed), the cancel is refused (409);
     restorePrevious: false cancels anyway and leaves the student without a bed for those dates.
     -> the cancelled booking, with restoredAllocation (or null) and resourcesNotRestored */
  cancel: async (ctx, allocationId, { reason, restorePrevious = true }) => {
    const day = await today(ctx);
    const restored = await guardOverlaps(() =>
      transaction(async tx => {
        const current = await hostelAllocationRepository.lockForUpdate(ctx.tenantId, allocationId, { dbc: tx });
        if (!current) throw notFound("Allocation");
        if (current.status === "CANCELLED") throw conflict("This allocation is already cancelled");
        if (current.fromDate < day) {
          throw unprocessable(`This allocation started on ${current.fromDate}; vacate it instead of cancelling`);
        }
        const previous = restorePrevious ? await transferredFrom(ctx, current, { dbc: tx }) : null;
        const range = previous && { fromDate: previous.fromDate, toDate: current.toDate };
        if (previous) await assertCanRestore(ctx, previous, current, range, { dbc: tx });

        /* The booking goes first: the student cannot hold both beds on the same day */
        const updated = await hostelAllocationRepository.update(
          ctx.tenantId,
          allocationId,
          { status: "CANCELLED", ...ending(ctx, "CANCELLED"), notes: appendNote(current.notes, reason) },
          { dbc: tx }
        );
        let notRestored = [];
        if (previous) {
          const back = await hostelAllocationRepository.update(
            ctx.tenantId,
            previous.id,
            { status: "ACTIVE", toDate: range.toDate, endReason: null, endedAt: null, endedBy: null },
            { dbc: tx }
          );
          notRestored = await resourceAssignmentService.undoTransfer(
            ctx,
            { previous, restored: back, cancelled: current },
            { dbc: tx }
          );
        }
        await resourceAssignmentService.followAllocation(ctx, current, updated, { dbc: tx });
        return previous && { id: previous.id, notRestored };
      })
    );
    return {
      ...(await announce(ctx, await allocationService.getById(ctx, allocationId))),
      restoredAllocation: restored ? await allocationService.getById(ctx, restored.id) : null,
      resourcesNotRestored: restored?.notRestored ?? []
    };
  },

  /* Move a resident to another bed from fromDate (default today, or the start of a booking that
     has not begun), in one transaction: the current allocation ends the day before (a booking
     moved before it starts is cancelled) and a new one, linked to it, runs to the old end date.
     Hostel-wide resources of the same hostel continue on the new bed; the others end. */
  transfer: async (ctx, allocationId, { roomId, bedNumber, fromDate, notes }) => {
    const day = await today(ctx);
    const id = await guardOverlaps(() =>
      transaction(async tx => {
        const current = await hostelAllocationRepository.lockForUpdate(ctx.tenantId, allocationId, { dbc: tx });
        if (!current) throw notFound("Allocation");
        if (current.status !== "ACTIVE") throw unprocessable("Only an active allocation can be transferred");
        if (current.endReason) throw conflict(`This allocation ${ENDED_BY[current.endReason](current.toDate)}`);
        const movesOn = fromDate ?? (current.fromDate > day ? current.fromDate : day);
        if (movesOn < current.fromDate) {
          throw unprocessable(`fromDate cannot be before the allocation's start (${current.fromDate})`);
        }
        if (current.toDate && movesOn > current.toDate) {
          throw unprocessable(`fromDate cannot be after the allocation's end (${current.toDate})`);
        }

        const rooms = await lockRooms(ctx, [current.roomId, roomId], { dbc: tx });
        const target = rooms.get(roomId);
        if (!target) throw unprocessable("roomId does not refer to an existing room");
        /* Within the room, the new bed must be named (the lowest free one could be their own) */
        if (roomId === current.roomId && (bedNumber === undefined || bedNumber === current.bedNumber)) {
          throw unprocessable(`The student is already in bed ${current.bedNumber} of ${roomLabel(target.room)}`);
        }
        const student = await residents.load(ctx, current.studentId);

        /* End the current bed first, so the student's own stay does not block the new one */
        const ended = await hostelAllocationRepository.update(
          ctx.tenantId,
          current.id,
          movesOn === current.fromDate
            ? { status: "CANCELLED", ...ending(ctx, "TRANSFERRED") }
            : { toDate: addDays(movesOn, -1), ...ending(ctx, "TRANSFERRED") },
          { dbc: tx }
        );
        const range = { fromDate: movesOn, toDate: current.toDate };
        const bed = await pickBed(ctx, { ...target, student, bedNumber, range }, { dbc: tx });
        await assertStudentFree(ctx, student, range, { dbc: tx });

        const created = await hostelAllocationRepository.create(
          ctx.tenantId,
          {
            studentId: current.studentId,
            hostelId: target.hostel.id,
            roomId,
            bedNumber: bed,
            ...range,
            source: "TRANSFER",
            previousAllocationId: current.id,
            allocatedBy: ctx.userId,
            notes
          },
          { dbc: tx }
        );
        await resourceAssignmentService.moveWithAllocation(ctx, current, ended, created, { dbc: tx });
        return created.id;
      })
    );
    return announce(ctx, await allocationService.getById(ctx, id));
  },

  /* For other submodules (allocationQueries.service.js) */
  ...allocationQueries
};

/* Shared with the roll-over and leaver services of this submodule */
export const allocationInternals = { lockRooms, pickBed, ending, present, today, withDetails, studentColumns };
