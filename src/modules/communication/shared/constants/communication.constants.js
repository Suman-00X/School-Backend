import { ROLE_GROUPS } from "../../../../common/auth/roles.js";

/* Delivery channels. IN_APP is always stored; EMAIL, SMS and WHATSAPP are delivered by jobs. */
export const CHANNELS = ["IN_APP", "EMAIL", "SMS", "WHATSAPP"];
/* Outbound channels: what a school's messages are counted and limited by (AUD-033) */
export const OUTBOUND_CHANNELS = ["EMAIL", "SMS", "WHATSAPP"];
/* A delivery's state (AUD-033):
   PENDING     waiting for its job
   QUEUED      accepted by the SMS/WhatsApp provider, waiting for its delivery report
   SENT        handed on (email: accepted by the mail server; SMS/WhatsApp: sent to the operator)
   DELIVERED   the provider reported it delivered (or read)
   FAILED      refused or undeliverable
   SKIPPED     not sent, with the reason (no number, no consent, template not registered,
               monthly limit, channel off or only logged on this server)
   STANDBY     a later channel of a fallback order, tried if the earlier ones fail
   NOT_NEEDED  a later channel of a fallback order that an earlier one made unnecessary */
export const DELIVERY_STATUSES = [
  "PENDING",
  "QUEUED",
  "SENT",
  "DELIVERED",
  "FAILED",
  "SKIPPED",
  "STANDBY",
  "NOT_NEEDED"
];

export const NOTIFICATION_TYPES = [
  "ANNOUNCEMENT",
  "MESSAGE",
  "ATTENDANCE_ABSENT",
  /* Teachers: registers they answer for were not taken that day */
  "ATTENDANCE_MISSED",
  /* Parents and class teachers: a student's attendance for the year fell below the threshold */
  "ATTENDANCE_LOW",
  "RESULTS_PUBLISHED",
  /* Students and parents: an exam's admit card is ready */
  "ADMIT_CARD_ISSUED",
  "INVOICE_ISSUED",
  "PAYMENT_RECEIVED",
  "REFUND_PROCESSED",
  /* Staff: a refund waits for approval (administrators), or was approved or rejected (its requester) */
  "REFUND_REQUESTED",
  "REFUND_APPROVED",
  "REFUND_REJECTED",
  /* Finance staff: an online payment the gateway reported differently from its order */
  "PAYMENT_REVIEW",
  "FEE_REMINDER",
  "IMPORT_COMPLETED",
  /* Teachers: asked to cover an absent teacher's lesson, or no longer */
  "SUBSTITUTION",
  /* Helpdesk tickets: new ones for handlers, assignments, replies and status changes */
  "HELPDESK",
  /* Administrators: the school reached its monthly SMS, WhatsApp or email limit */
  "MESSAGING_LIMIT"
];

export const ANNOUNCEMENT_STATUSES = ["DRAFT", "SCHEDULED", "PUBLISHED"];
/* Who an announcement can go to: every role, the module managers (HR, library, transport,
   hostel, inventory, helpdesk) included. Staff roles are reached through their accounts;
   students and parents optionally by class or section. */
export const AUDIENCE_ROLES = [
  "ADMIN",
  "PRINCIPAL",
  "ACCOUNTANT",
  "STAFF",
  ...ROLE_GROUPS.MODULE_MANAGERS,
  "TEACHER",
  "STUDENT",
  "PARENT"
];

/* Recipients per fan-out batch */
export const FANOUT_BATCH = 500;
