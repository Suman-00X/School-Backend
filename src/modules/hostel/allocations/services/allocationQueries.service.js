/* Reads of bed allocations for other submodules (booked beds, current and upcoming stays,
   billing segments), with the detail columns and presentation they share with the allocation service */
import { eq, inArray, notInArray } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { notEnded, overlapsRange, phaseOf } from "../../shared/utils/dateRange.util.js";
import { hostelAllocations as allocations } from "../models/hostelAllocation.schema.js";
import { hostelAllocationRepository } from "../repositories/hostelAllocation.repository.js";

export const studentColumns = {
  columns: { id: true, userId: true, studentCode: true, admissionNumber: true },
  with: { user: { columns: { firstName: true, lastName: true } } }
};

export const withDetails = {
  student: studentColumns,
  hostel: { columns: { id: true, name: true, code: true, residentGender: true } },
  room: { columns: { id: true, roomNumber: true, floor: true, roomType: true, monthlyFee: true, status: true } }
};

export const isActive = eq(allocations.status, "ACTIVE");

export const today = ctx => tenantToday(ctx.tenantId);

/* Adds the derived phase (UPCOMING, CURRENT, ENDED, CANCELLED) */
export const present = (row, day) => row && { ...row, phase: phaseOf(row, day) };

export const allocationQueries = {
  /* For other submodules */

  /* ACTIVE allocations in these rooms that share a day with the range (default: today) */
  bookedBeds: async (ctx, roomIds, range, { dbc = db, withStudent = true, exceptIds = [] } = {}) => {
    if (!roomIds.length) return [];
    const day = range ? null : await today(ctx);
    const { fromDate, toDate } = range ?? { fromDate: day, toDate: day };
    return hostelAllocationRepository.findMany(ctx.tenantId, {
      dbc,
      conditions: [
        inArray(allocations.roomId, roomIds),
        isActive,
        overlapsRange(allocations, fromDate, toDate),
        exceptIds.length && notInArray(allocations.id, exceptIds)
      ].filter(Boolean),
      with: withStudent ? { student: studentColumns } : undefined
    });
  },

  /* Current and upcoming allocations (what a room or hostel change must not strand) */
  notEndedInRooms: async (ctx, roomIds, { dbc = db } = {}) =>
    roomIds.length
      ? hostelAllocationRepository.findMany(ctx.tenantId, {
          dbc,
          conditions: [inArray(allocations.roomId, roomIds), notEnded(allocations, await today(ctx))]
        })
      : [],

  notEndedInHostel: async (ctx, hostelId) =>
    hostelAllocationRepository.findMany(ctx.tenantId, {
      conditions: [eq(allocations.hostelId, hostelId), notEnded(allocations, await today(ctx))],
      with: { student: studentColumns }
    }),

  /* Current and upcoming beds of these students, with hostel, room and warden contact */
  notEndedForStudents: async (ctx, studentIds) => {
    if (!studentIds.length) return [];
    const day = await today(ctx);
    const rows = await hostelAllocationRepository.findMany(ctx.tenantId, {
      conditions: [inArray(allocations.studentId, studentIds), notEnded(allocations, day)],
      orderBy: [allocations.fromDate, allocations.createdAt],
      with: {
        ...withDetails,
        hostel: {
          columns: { id: true, name: true, code: true, residentGender: true, address: true, contactPhone: true },
          with: { warden: { columns: { firstName: true, lastName: true, phone: true } } }
        }
      }
    });
    return rows.map(row => present(row, day));
  },

  /* One allocation (any status), for tying resources to it */
  findById: (ctx, allocationId, { dbc = db } = {}) =>
    hostelAllocationRepository.findById(ctx.tenantId, allocationId, {
      dbc,
      with: { room: { columns: { roomNumber: true } }, hostel: { columns: { name: true } } }
    }),

  lockForUpdate: (ctx, allocationId, { dbc }) =>
    hostelAllocationRepository.lockForUpdate(ctx.tenantId, allocationId, { dbc }),

  /* For hostel billing (AUD-032): ACTIVE allocations sharing a day with [fromDate, toDate],
     optionally of some students, with the room's monthly fee (its room type's rate)
     -> [{ studentId, from, to, monthlyFee, label }] */
  billingSegments: async (ctx, { fromDate, toDate }, studentIds, { dbc = db } = {}) => {
    if (studentIds && !studentIds.length) return [];
    const rows = await hostelAllocationRepository.findMany(ctx.tenantId, {
      dbc,
      conditions: [
        isActive,
        overlapsRange(allocations, fromDate, toDate),
        studentIds && inArray(allocations.studentId, studentIds)
      ].filter(Boolean),
      orderBy: [allocations.fromDate, allocations.createdAt],
      with: {
        hostel: { columns: { name: true } },
        room: { columns: { roomNumber: true, roomType: true, monthlyFee: true } }
      }
    });
    return rows.map(row => ({
      studentId: row.studentId,
      from: row.fromDate,
      to: row.toDate,
      monthlyFee: row.room.monthlyFee,
      label: `${row.hostel.name}, room ${row.room.roomNumber}${row.room.roomType ? ` (${row.room.roomType})` : ""}`
    }));
  }
};
