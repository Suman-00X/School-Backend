/* What a backup covers: the platform registry and every registered school, with direct
   (unpooled) admin connections. Read from the live registry; a failure here must stop the
   backup (it used to yield an empty list and a "successful" backup). */
import { drizzle } from "drizzle-orm/node-postgres";
import env from "../../../src/common/config/env.config.js";
import { decryptField } from "../../../src/common/crypto/fieldEncryption.js";
import { platformAdminUrl, platformDatabaseName, schoolAdminUrl } from "../../../src/common/tenancy/adminUrls.js";
import { platformTenants } from "../../../src/common/tenancy/registry.schema.js";
import { fail, mongoTarget, pgTarget, withPg } from "./common.js";

export const schoolMongo = record =>
  record.mongoUrl ? mongoTarget(decryptField(record.mongoUrl)) : mongoTarget(env.mongoUri, record.mongoDatabaseName);

export const loadInventory = async () => {
  const platformUrl = platformAdminUrl();
  let records;
  try {
    records = await withPg(platformUrl, client =>
      drizzle({ client }).select().from(platformTenants).orderBy(platformTenants.code)
    );
  } catch (error) {
    throw fail(`Cannot read the school registry at ${pgTarget(platformUrl).where}: ${error.message}`);
  }
  return {
    platform: {
      database: platformDatabaseName(),
      postgresUrl: platformUrl,
      mongo: mongoTarget(env.mongoUri)
    },
    schools: records.map(record => ({
      code: record.code,
      record,
      postgresUrl: schoolAdminUrl(record),
      mongo: schoolMongo(record)
    }))
  };
};
