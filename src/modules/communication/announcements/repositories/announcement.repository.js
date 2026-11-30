import mongoose from "mongoose";
import { createMongoRepository } from "../../../../common/database/mongoRepository.js";
import { Announcement } from "../models/announcement.model.js";

const plain = doc => {
  if (!doc) return null;
  const { _id, __v, ...rest } = doc;
  return { id: String(_id), ...rest };
};

export const announcementRepository = {
  ...createMongoRepository(Announcement),

  /* Change the state only if it is still `expected` (one atomic update) -> the updated
     announcement, or null when it changed meanwhile */
  transition: async (tenantId, id, expected, changes) =>
    mongoose.isValidObjectId(id)
      ? plain(
          await Announcement.findOneAndUpdate(
            { _id: id, tenantId, ...expected },
            { $set: changes },
            {
              returnDocument: "after"
            }
          ).lean()
        )
      : null,

  /* AUD-056: claim a scheduled publication for its fan-out, once -> the announcement, or null
     when it is not scheduled for `publishAt`, or another fan-out holds it */
  claimFanOut: async (tenantId, id, publishAt) =>
    plain(
      await Announcement.findOneAndUpdate(
        {
          _id: id,
          tenantId,
          status: "SCHEDULED",
          publishAt,
          $or: [{ fanOutOf: null }, { fanOutOf: publishAt }]
        },
        { $set: { fanOutOf: publishAt } },
        { returnDocument: "after" }
      ).lean()
    )
};
