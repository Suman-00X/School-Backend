import env from "../config/env.config.js";
import { createLocalDriver } from "./local.driver.js";

/* Object storage: S3 (or any S3-compatible service) in production, local disk otherwise.

     await storage.put(key, buffer, { contentType });
     const url = await storage.signedUrl(key, { fileName, expiresInSeconds: 900 });

   Keys are chosen by callers and should start with the tenant id. */

let driver = null;

const getDriver = async () => {
  if (driver) return driver;
  if (env.storage.driver === "s3") {
    const { createS3Driver } = await import("./s3.driver.js");
    driver = createS3Driver(env.storage);
  } else {
    driver = createLocalDriver(env.storage.localDir);
  }
  return driver;
};

/* A prefix names a folder ("<tenantId>/"): never empty, so nothing can list or remove the
   whole store by mistake */
const folder = prefix => {
  if (typeof prefix !== "string" || !/^[\w.-]+\/([\w.-]+\/)*$/.test(prefix)) {
    throw new Error(`Storage prefix must be a folder such as "<tenantId>/" (got "${prefix}")`);
  }
  return prefix;
};

export const storage = {
  put: async (key, body, options = {}) => (await getDriver()).put(key, body, options),
  getStream: async key => (await getDriver()).getStream(key),
  remove: async key => (await getDriver()).remove(key),
  signedUrl: async (key, options = {}) => (await getDriver()).signedUrl(key, options),
  /* A file on disk, streamed (school archives) */
  putFile: async (key, filePath, options = {}) => (await getDriver()).putFile(key, filePath, options),
  /* Every object under a prefix ("<tenantId>/") -> [{ key, size }]; removing them all */
  list: async prefix => (await getDriver()).list(folder(prefix)),
  removePrefix: async prefix => (await getDriver()).removePrefix(folder(prefix))
};
