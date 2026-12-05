import { GENDER_FOR_RESIDENTS, RESOURCE_TYPE_LABELS } from "../constants/hostel.constants.js";
import { fullName as personName } from "../../../../common/utils/format.util.js";

/* Hostel screens show no name (null) when there is no person */
// eslint-disable-next-line no-restricted-syntax -- hostel wrapper over common fullName
export const fullName = user => personName(user) || null;

/* "Room 101, Boys Hostel" */
export const roomLabel = (room, hostel) => `Room ${room.roomNumber}${hostel ? `, ${hostel.name}` : ""}`;

/* "L-12 (locker)", "Veg (mess plan)", "Stand 3 (bicycle stand)" */
export const resourceLabel = resource =>
  `${resource.name} (${(resource.customType ?? RESOURCE_TYPE_LABELS[resource.resourceType]).toLowerCase()})`;

/* Bed numbers 1..capacity that are not in `taken` */
export const freeBeds = (capacity, taken) => {
  const occupied = new Set(taken);
  return Array.from({ length: capacity }, (_, i) => i + 1).filter(bed => !occupied.has(bed));
};

/* Whether a hostel takes residents of this account gender. No gender (not recorded) is not blocked. */
export const admitsGender = (hostel, gender) => {
  const required = GENDER_FOR_RESIDENTS[hostel.residentGender];
  return !required || !gender || gender === required;
};

/* null when the person may live in the hostel, otherwise why not.
   An account without a gender is not blocked: the school has not recorded it. */
export const genderMismatch = (hostel, user) => {
  if (admitsGender(hostel, user?.gender)) return null;
  const residents = hostel.residentGender === "BOYS" ? "boys" : "girls";
  return `${fullName(user)} cannot stay in ${hostel.name}: it is a ${residents}' hostel and their recorded gender is ${user.gender}`;
};
