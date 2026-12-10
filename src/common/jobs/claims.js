import mongoose from "mongoose";
import { tenantModel } from "../database/mongo.js";

/* Once-only side effects across retries, duplicate events and concurrent workers:

     if (!(await claimOnce(`results:${examId}`))) return;   // someone already did it

   The claim is a document with a unique key, so exactly one caller wins.
   Claims expire after 90 days. */
const claimSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 90 }
});

const JobClaim = tenantModel("JobClaim", claimSchema);

/* The unique index must exist before the first claim on a school's database: a duplicate
   written while it is still building makes the build fail for good. Built here, once per
   school connection and process, even where autoIndex is off (production), whose
   Model.init() builds nothing. */
const indexedConnections = new WeakSet();
const ensureClaimIndex = async () => {
  const connection = JobClaim.db;
  if (indexedConnections.has(connection)) return;
  await JobClaim.createIndexes();
  indexedConnections.add(connection);
};

export const claimOnce = async key => {
  await ensureClaimIndex();
  try {
    await JobClaim.create({ key });
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
};

/* Has someone claimed the key (and not released it)? For showing that a once-only action was done */
export const isClaimed = async key => Boolean(await JobClaim.exists({ key }));

/* Release a claim (e.g. when the side effect failed and should be retried) */
export const releaseClaim = key => JobClaim.deleteOne({ key });
