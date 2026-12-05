import { subscribe } from "../../../common/events/events.js";
import { IMPORT_COMPLETED } from "../../administration/imports/index.js";
import { notificationService } from "../notifications/index.js";
import { messages } from "../shared/templates/messages.js";

const IMPORT_LABELS = {
  STUDENTS: "Student",
  STAFF: "Staff",
  FEE_BALANCES: "Opening balance",
  PAST_PAYMENTS: "Past payment",
  LIBRARY_BOOKS: "Library book",
  INVENTORY_STOCK: "Opening stock"
};

/* The person who started an import hears when it finishes */
subscribe(
  IMPORT_COMPLETED,
  "communication.importCompleted",
  async ({ tenantId, importId, userId, type, succeeded, skipped, failed }) => {
    await notificationService.notify(
      { tenantId },
      {
        userIds: [userId],
        type: "IMPORT_COMPLETED",
        ...messages.importCompleted({ label: IMPORT_LABELS[type], succeeded, skipped, failed }),
        data: { importId }
      }
    );
  }
);
