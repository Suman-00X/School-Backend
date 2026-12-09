/* Bed checks inside an allocation transaction: locking rooms, one bed per student per day,
   picking a free bed, and whether the bed a transfer left can be given back */
import { eq, notInArray } from "drizzle-orm";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { hostelService } from "../../hostels/index.js";
import { roomService } from "../../rooms/index.js";
import { residents } from "../../shared/services/residents.service.js";
import { describeRange, overlapsRange } from "../../shared/utils/dateRange.util.js";
import { freeBeds, fullName, genderMismatch, roomLabel } from "../../shared/utils/hostel.util.js";
import { hostelAllocations as allocations } from "../models/hostelAllocation.schema.js";
import { hostelAllocationRepository } from "../repositories/hostelAllocation.repository.js";
import { allocationQueries, isActive } from "./allocationQueries.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Lock the rooms, then return each with its active hostel */
export const lockRooms = async (ctx, roomIds, { dbc }) => {
  const rows = await roomService.lockForUpdate(ctx, [...new Set(roomIds)], { dbc });
  const rooms = new Map();
  for (const room of rows) {
    const hostel = await hostelService.findById(ctx, room.hostelId, { dbc });
    if (hostel) rooms.set(room.id, { room, hostel });
  }
  return rooms;
};

/* A student holds one bed per day: refuse a range that meets another of their allocations */
export const assertStudentFree = async (ctx, student, range, { dbc, exceptIds = [] }) => {
  const other = await hostelAllocationRepository.findOne(
    ctx.tenantId,
    [
      eq(allocations.studentId, student.id),
      isActive,
      overlapsRange(allocations, range.fromDate, range.toDate),
      exceptIds.length && notInArray(allocations.id, exceptIds)
    ].filter(Boolean),
    { dbc, with: { room: { columns: { roomNumber: true } }, hostel: { columns: { name: true } } } }
  );
  if (other) {
    throw conflict(
      `${student.name} already has bed ${other.bedNumber} in ${roomLabel(other.room, other.hostel)} ${describeRange(other)}; ` +
        "shorten, cancel or transfer that allocation first"
    );
  }
};

/* The bed a student gets in a locked room for `range`: the requested one, or the lowest bed
   free for the whole range. `continuing`: an existing resident (date change, roll-over), so the
   room's status and the gender rule were already met. */
export const pickBed = async (
  ctx,
  { room, hostel, student, bedNumber, range, continuing, exceptIds = [] },
  { dbc }
) => {
  const label = roomLabel(room, hostel);
  if (!continuing) {
    if (room.status !== "AVAILABLE") {
      throw unprocessable(
        `${label} is ${room.status === "CLOSED" ? "closed" : "under maintenance"} and cannot take residents`
      );
    }
    const mismatch = genderMismatch(hostel, student.account);
    if (mismatch) throw unprocessable(mismatch);
  }
  const bookings = await allocationQueries.bookedBeds(ctx, [room.id], range, { dbc, exceptIds });

  if (bedNumber !== undefined) {
    if (bedNumber > room.capacity) {
      throw unprocessable(`${label} has beds 1 to ${room.capacity}; bed ${bedNumber} does not exist`);
    }
    const holder = bookings.find(booking => booking.bedNumber === bedNumber);
    if (holder) {
      throw conflict(
        `Bed ${bedNumber} in ${label} is booked by ${fullName(holder.student.user)} ${describeRange(holder)}`
      );
    }
    return bedNumber;
  }
  const [lowest] = freeBeds(
    room.capacity,
    bookings.map(booking => booking.bedNumber)
  );
  if (!lowest) throw unprocessable(`${label} has no bed free for the whole stay ${describeRange(range)}`);
  return lowest;
};

/* The allocation a transfer booking was moved from, locked, while it still ends where the
   transfer left it (the day before the booking, or cancelled when moved before it began);
   null for other bookings, or when the old allocation has changed since */
export const transferredFrom = async (ctx, booking, { dbc }) => {
  if (booking.source !== "TRANSFER" || !booking.previousAllocationId) return null;
  const previous = await hostelAllocationRepository.lockForUpdate(ctx.tenantId, booking.previousAllocationId, { dbc });
  if (previous?.endReason !== "TRANSFERRED") return null;
  const endsBefore = previous.status === "ACTIVE" && previous.toDate === addDays(booking.fromDate, -1);
  const movedBeforeStart = previous.status === "CANCELLED" && previous.fromDate === booking.fromDate;
  return endsBefore || movedBeforeStart ? previous : null;
};

/* The old bed can be given back for `range`: the room still takes residents, under the
   boys/girls rule, and nobody else has the bed (nor the student another one) on those days */
export const assertCanRestore = async (ctx, previous, booking, range, { dbc }) => {
  const target = (await lockRooms(ctx, [previous.roomId], { dbc })).get(previous.roomId);
  const student = await residents.load(ctx, previous.studentId);
  const bed = target ? `bed ${previous.bedNumber} in ${roomLabel(target.room, target.hostel)}` : "their old bed";
  const refuse = why =>
    conflict(
      `Cancelling this transfer would give ${student.name} back ${bed} ${describeRange(range)}, but ${why}. ` +
        "Transfer this booking to another bed instead, or cancel it with restorePrevious: false to leave the student without a bed"
    );
  if (!target) throw refuse("the room no longer exists");
  const { room, hostel } = target;
  if (room.status !== "AVAILABLE") {
    throw refuse(`the room is ${room.status === "CLOSED" ? "closed" : "under maintenance"}`);
  }
  if (previous.bedNumber > room.capacity) throw refuse(`the room now has ${plural(room.capacity, "bed")}`);
  const mismatch = genderMismatch(hostel, student.account);
  if (mismatch) throw refuse(mismatch.replace(`${student.name} cannot`, "they cannot"));
  const exceptIds = [previous.id, booking.id];
  const holder = (await allocationQueries.bookedBeds(ctx, [room.id], range, { dbc, exceptIds })).find(
    other => other.bedNumber === previous.bedNumber
  );
  if (holder) throw refuse(`it is booked by ${fullName(holder.student.user)} ${describeRange(holder)}`);
  await assertStudentFree(ctx, student, range, { dbc, exceptIds });
};
