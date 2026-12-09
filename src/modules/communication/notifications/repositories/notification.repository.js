import { createMongoRepository } from "../../../../common/database/mongoRepository.js";
import { Notification } from "../models/notification.model.js";

export const notificationRepository = {
  ...createMongoRepository(Notification),

  /* -> ids of the inserted notifications. A notification whose onceKey exists already is
     skipped (duplicate key), the others are inserted. */
  insertMany: async (tenantId, docs) => {
    try {
      return (
        await Notification.insertMany(
          docs.map(doc => ({ ...doc, tenantId })),
          { ordered: false }
        )
      ).map(d => String(d._id));
    } catch (error) {
      const writeErrors = error.writeErrors ?? [];
      const duplicatesOnly = writeErrors.length > 0 && writeErrors.every(e => (e.code ?? e.err?.code) === 11000);
      if (!duplicatesOnly) throw error;
      return (error.insertedDocs ?? []).map(d => String(d._id));
    }
  },

  /* Of these users, those who already have a notification of this type for this record
     (data.<key> = value): a retried fan-out skips them */
  alreadyNotified: async (tenantId, { type, key, value, userIds }) =>
    new Set(
      (
        await Notification.find(
          { tenantId, type, [`data.${key}`]: value, userId: { $in: userIds } },
          { userId: 1 }
        ).lean()
      ).map(n => n.userId)
    ),

  /* Counted in the database (AUD-086), not read into memory: { recipients, byStatus:
     [{ channel, status, n }] } of the notifications matching the filter */
  deliveryCounts: async (tenantId, filter) => {
    const [result] = await Notification.aggregate([
      { $match: { tenantId, ...filter } },
      {
        $facet: {
          recipients: [{ $count: "n" }],
          byStatus: [
            { $unwind: "$deliveries" },
            { $group: { _id: { channel: "$deliveries.channel", status: "$deliveries.status" }, n: { $sum: 1 } } }
          ]
        }
      }
    ]);
    return {
      recipients: result?.recipients[0]?.n ?? 0,
      byStatus: (result?.byStatus ?? []).map(({ _id, n }) => ({ channel: _id.channel, status: _id.status, n }))
    };
  },

  setDelivery: (notificationId, channel, changes) =>
    Notification.updateOne(
      { _id: notificationId, "deliveries.channel": channel },
      { $set: Object.fromEntries(Object.entries(changes).map(([key, value]) => [`deliveries.$.${key}`, value])) }
    )
};
