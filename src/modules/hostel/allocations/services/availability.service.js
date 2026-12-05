import { roomService } from "../../rooms/index.js";
import { residents } from "../../shared/services/residents.service.js";
import { admitsGender, freeBeds } from "../../shared/utils/hostel.util.js";
import { allocationService } from "./allocation.service.js";
import { sumOf } from "../../../../common/utils/number.util.js";

export const availabilityService = {
  /* Beds free for the whole of [fromDate, toDate] (toDate omitted: from fromDate on) in rooms
     that take residents (AVAILABLE), per hostel and per room type. With studentId (or gender),
     only hostels that take that student (or gender) under the boys/girls rule; a student with
     no recorded gender sees every hostel, as booking would allow. */
  beds: async (ctx, { fromDate, toDate = null, hostelId, roomType, studentId, gender }) => {
    const student = studentId ? await residents.load(ctx, studentId) : null;
    const forGender = student ? (student.account?.gender ?? null) : (gender ?? null);
    const rooms = (await roomService.findBookable(ctx, { hostelId, roomType })).filter(room =>
      admitsGender(room.hostel, forGender)
    );
    const bookings = await allocationService.bookedBeds(
      ctx,
      rooms.map(room => room.id),
      { fromDate, toDate },
      { withStudent: false }
    );

    const hostels = new Map();
    for (const room of rooms) {
      const free = freeBeds(
        room.capacity,
        bookings.filter(booking => booking.roomId === room.id).map(booking => booking.bedNumber)
      );
      if (!hostels.has(room.hostel.id)) hostels.set(room.hostel.id, { ...room.hostel, rooms: [] });
      hostels.get(room.hostel.id).rooms.push({
        id: room.id,
        roomNumber: room.roomNumber,
        floor: room.floor,
        roomType: room.roomType,
        monthlyFee: room.monthlyFee,
        capacity: room.capacity,
        free: free.length,
        freeBeds: free
      });
    }

    const result = [...hostels.values()].map(hostel => {
      const types = new Map();
      for (const room of hostel.rooms) {
        const key = room.roomType ?? null;
        if (!types.has(key)) types.set(key, { roomType: key, rooms: 0, capacity: 0, free: 0 });
        const type = types.get(key);
        type.rooms++;
        type.capacity += room.capacity;
        type.free += room.free;
      }
      return {
        ...hostel,
        capacity: sumOf(hostel.rooms.map(room => room.capacity)),
        free: sumOf(hostel.rooms.map(room => room.free)),
        byRoomType: [...types.values()],
        rooms: hostel.rooms
      };
    });

    return {
      fromDate,
      toDate,
      studentId: student?.id ?? null,
      gender: forGender,
      totals: {
        hostels: result.length,
        rooms: rooms.length,
        capacity: sumOf(result.map(row => row.capacity)),
        free: sumOf(result.map(row => row.free))
      },
      hostels: result
    };
  }
};
