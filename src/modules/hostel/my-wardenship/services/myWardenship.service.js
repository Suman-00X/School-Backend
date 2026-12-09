import { allocationService } from "../../allocations/index.js";
import { hostelService } from "../../hostels/index.js";
import { fullName } from "../../shared/utils/hostel.util.js";

/* Enough for a warden to know who sleeps where (U37): no fees, notes or who allocated */
const toResident = allocation => ({
  allocationId: allocation.id,
  student: {
    id: allocation.student.id,
    name: fullName(allocation.student.user),
    studentCode: allocation.student.studentCode,
    admissionNumber: allocation.student.admissionNumber
  },
  room: { id: allocation.room.id, roomNumber: allocation.room.roomNumber, floor: allocation.room.floor },
  bedNumber: allocation.bedNumber,
  fromDate: allocation.fromDate,
  toDate: allocation.toDate
});

const byRoomAndBed = (a, b) =>
  a.room.roomNumber.localeCompare(b.room.roomNumber, undefined, { numeric: true }) || a.bedNumber - b.bedNumber;

/* Every bed of a hostel in one phase (a hostel holds at most a few hundred) */
const residentsIn = async (ctx, hostelId, phase) =>
  (await allocationService.list(ctx, { hostelId, phase, page: 1, limit: 5000 })).rows
    .map(toResident)
    .sort(byRoomAndBed);

export const myWardenshipService = {
  /* Each hostel the caller is warden of: today's residents by room and bed, and beds booked ahead */
  get: async ctx => {
    const hostels = await hostelService.wardenedBy(ctx, ctx.userId);
    return Promise.all(
      hostels.map(async hostel => {
        const [residents, upcoming] = await Promise.all([
          residentsIn(ctx, hostel.id, "CURRENT"),
          residentsIn(ctx, hostel.id, "UPCOMING")
        ]);
        return {
          hostel: { id: hostel.id, name: hostel.name, code: hostel.code, contactPhone: hostel.contactPhone },
          residents,
          upcoming
        };
      })
    );
  }
};
