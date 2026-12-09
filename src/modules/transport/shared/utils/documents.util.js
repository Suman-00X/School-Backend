import { VEHICLE_DOCUMENTS } from "../constants/transport.constants.js";

/* A vehicle's documents that ran out before `today` (U41): [{ document, label, expiresOn }].
   Seats can still be assigned on such a vehicle (the school may be renewing them); the
   answers flag it so the office sees it before parents do. */
export const expiredDocuments = (vehicle, today) =>
  vehicle
    ? VEHICLE_DOCUMENTS.filter(({ field }) => vehicle[field] && vehicle[field] < today).map(
        ({ field, document, label }) => ({ document, label, expiresOn: vehicle[field] })
      )
    : [];

/* "permit expired on 2026-12-01, insurance expired on 2026-11-30" */
export const expiredText = documents =>
  documents.map(d => `${d.label.toLowerCase()} expired on ${d.expiresOn}`).join(", ");
