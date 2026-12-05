import fs from "node:fs";
import path from "node:path";
import env from "../config/env.config.js";
import { createDownloadToken } from "./signedToken.js";

/* Files on local disk; downloads go through GET /files/signed/:token */
export const createLocalDriver = baseDir => {
  const root = path.resolve(baseDir);

  const resolveKey = key => {
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage key");
    return full;
  };

  const driver = {
    name: "local",

    put: async (key, body) => {
      const full = resolveKey(key);
      await fs.promises.mkdir(path.dirname(full), { recursive: true });
      await fs.promises.writeFile(full, body);
      return { key };
    },

    getStream: async key => {
      const full = resolveKey(key);
      await fs.promises.access(full);
      return fs.createReadStream(full);
    },

    remove: async key => {
      await fs.promises.rm(resolveKey(key), { force: true });
    },

    /* Upload a file already on disk (large archives: never read whole into memory) */
    putFile: async (key, filePath) => {
      const full = resolveKey(key);
      await fs.promises.mkdir(path.dirname(full), { recursive: true });
      await fs.promises.copyFile(filePath, full);
      return { key };
    },

    /* Every object under a prefix ("<tenantId>/") -> [{ key, size }] */
    list: async prefix => {
      const base = resolveKey(prefix.replace(/\/$/, ""));
      const found = [];
      const walk = async dir => {
        let entries;
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch (error) {
          if (error.code === "ENOENT") return;
          throw error;
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.isFile()) {
            const { size } = await fs.promises.stat(full);
            found.push({ key: path.relative(root, full).split(path.sep).join("/"), size });
          }
        }
      };
      await walk(base);
      return found.sort((a, b) => a.key.localeCompare(b.key));
    },

    /* Remove everything under a prefix -> objects removed */
    removePrefix: async prefix => {
      const objects = await driver.list(prefix);
      await fs.promises.rm(resolveKey(prefix.replace(/\/$/, "")), { recursive: true, force: true });
      return objects.length;
    },

    signedUrl: async (key, { fileName, contentType, expiresInSeconds = 900 } = {}) =>
      `${env.appUrl}/files/signed/${createDownloadToken({ key, fileName, contentType, expiresInSeconds })}`
  };
  return driver;
};
