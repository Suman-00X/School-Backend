/* Delivery channels. IN_APP is always stored; EMAIL/SMS are delivered by jobs. */
export const CHANNELS = ["IN_APP", "EMAIL", "SMS"];
export const DELIVERY_STATUSES = ["PENDING", "SENT", "FAILED", "SKIPPED"];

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
  "HELPDESK"
];

export const ANNOUNCEMENT_STATUSES = ["DRAFT", "SCHEDULED", "PUBLISHED"];
export const AUDIENCE_ROLES = ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF", "TEACHER", "STUDENT", "PARENT"];

/* Recipients per fan-out batch */
export const FANOUT_BATCH = 500;
