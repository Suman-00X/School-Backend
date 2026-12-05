import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import mongoose from "mongoose";
import pg from "pg";
import { decryptField, isEncrypted } from "../../../../common/crypto/fieldEncryption.js";
import { schoolAdminUrl } from "../../../../common/tenancy/adminUrls.js";
import { mongoUrlFor } from "../../../../common/tenancy/context.js";
import { storage } from "../../../../common/storage/storage.js";
import { csvQuote } from "../../../../common/export/csv.js";

/* One school's data as files in a folder, ready to be archived (AUD-038):

     postgres/<table>.csv        every table of the school's PostgreSQL database (one
                                 consistent snapshot: REPEATABLE READ), header row first
     mongo/<collection>.jsonl    every MongoDB collection, one JSON document per line
     files/<key>                 every uploaded file under the school's storage prefix
     manifest.json               what is where: tables and columns with row counts, collections
                                 with document counts, files with size and SHA-256
     README.txt                  the same, for people

   Values encrypted at rest (enc:v1:…) are decrypted: the archive is the school's own data,
   handed to the school, and ciphertext would be useless to it. Credentials are never written:
   password, token and refresh hashes, keyed digests and access tokens (a school's WhatsApp
   token) are left empty. */

const FETCH = 1000;
/* Columns whose values are secrets or keyed digests, not school data */
const SECRET_COLUMN = /(^|_)(password|secret|totp|token)(_|$)|_hash$|_digest$/;

const open = value => {
  if (!isEncrypted(value)) return value;
  try {
    return decryptField(value);
  } catch {
    return value;
  }
};

const csvValue = value => {
  if (value === null || value === undefined) return "";
  let text;
  if (value instanceof Date) text = value.toISOString();
  else if (Buffer.isBuffer(value)) text = value.toString("base64");
  else if (typeof value === "object") text = JSON.stringify(value);
  else text = String(open(value));
  return csvQuote(text);
};

const quoteIdent = name => `"${String(name).replace(/"/g, '""')}"`;

/* A write stream that can be awaited per line (backpressure) and closed */
const lineWriter = file => {
  const stream = fs.createWriteStream(file);
  return {
    write: line =>
      new Promise((resolve, reject) => {
        if (stream.write(`${line}\n`)) resolve();
        else stream.once("drain", resolve).once("error", reject);
      }),
    close: () => new Promise((resolve, reject) => stream.end(error => (error ? reject(error) : resolve())))
  };
};

const exportPostgres = async (record, dir) => {
  await fs.promises.mkdir(path.join(dir, "postgres"), { recursive: true });
  const client = new pg.Client({ connectionString: schoolAdminUrl(record) });
  await client.connect();
  const tables = [];
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: names } = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
    );
    for (const { table_name: table } of names) {
      const file = `postgres/${table}.csv`;
      const out = lineWriter(path.join(dir, file));
      let columns = null;
      let redacted = [];
      let rows = 0;
      try {
        await client.query(`DECLARE school_export NO SCROLL CURSOR FOR SELECT * FROM ${quoteIdent(table)}`);
        for (;;) {
          const batch = await client.query(`FETCH ${FETCH} FROM school_export`);
          if (!columns) {
            columns = batch.fields.map(field => field.name);
            redacted = columns.filter(column => SECRET_COLUMN.test(column));
            await out.write(columns.map(csvValue).join(","));
          }
          for (const row of batch.rows) {
            await out.write(columns.map(column => (redacted.includes(column) ? "" : csvValue(row[column]))).join(","));
          }
          rows += batch.rows.length;
          if (batch.rows.length < FETCH) break;
        }
        await client.query("CLOSE school_export");
      } finally {
        await out.close();
      }
      tables.push({ table, file, columns, rows, ...(redacted.length && { left_empty: redacted }) });
    }
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
  return tables;
};

const exportMongo = async (record, dir) => {
  await fs.promises.mkdir(path.join(dir, "mongo"), { recursive: true });
  const own = Boolean(record.mongoUrl);
  const connection = own
    ? await mongoose.createConnection(mongoUrlFor(record)).asPromise()
    : mongoose.connection.useDb(record.mongoDatabaseName, { useCache: true });
  const collections = [];
  try {
    const names = (await connection.db.listCollections({}, { nameOnly: true }).toArray())
      .map(collection => collection.name)
      .filter(name => !name.startsWith("system."))
      .sort();
    for (const name of names) {
      const file = `mongo/${name}.jsonl`;
      const out = lineWriter(path.join(dir, file));
      let documents = 0;
      try {
        for await (const document of connection.db.collection(name).find({})) {
          await out.write(JSON.stringify(document, (key, value) => (typeof value === "string" ? open(value) : value)));
          documents += 1;
        }
      } finally {
        await out.close();
      }
      collections.push({ collection: name, file, documents });
    }
  } finally {
    if (own) await connection.close();
  }
  return collections;
};

const exportFiles = async (record, dir) => {
  const files = [];
  for (const { key } of await storage.list(`${record.id}/`)) {
    const relative = `files/${key}`;
    const target = path.join(dir, ...relative.split("/"));
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const hash = createHash("sha256");
    let size = 0;
    await pipeline(
      await storage.getStream(key),
      async function* measure(source) {
        for await (const chunk of source) {
          hash.update(chunk);
          size += chunk.length;
          yield chunk;
        }
      },
      fs.createWriteStream(target)
    );
    files.push({ key, path: relative, size, sha256: hash.digest("hex") });
  }
  return files;
};

const readme = (manifest, contents) =>
  [
    `Data export of ${manifest.school.name} (${manifest.school.code})`,
    `Made ${manifest.exportedAt}`,
    "",
    `postgres/  ${contents.tables} tables as CSV (UTF-8, header row first), ${contents.rows} rows in all`,
    `mongo/     ${contents.collections} collections as JSON lines, ${contents.documents} documents in all`,
    `files/     ${contents.files} uploaded files (${contents.fileBytes} bytes), at their storage paths`,
    "manifest.json lists every table with its columns and rows, every collection and every file with its SHA-256.",
    "",
    "Encrypted fields are decrypted. Passwords, sign-in tokens and keyed digests are not included."
  ].join("\n");

/* Write the school's data into dir -> { manifest, contents } */
export const buildSchoolArchive = async (record, dir) => {
  const exportedAt = new Date().toISOString();
  const [tables, collections, files] = [
    await exportPostgres(record, dir),
    await exportMongo(record, dir),
    await exportFiles(record, dir)
  ];
  const contents = {
    tables: tables.length,
    rows: tables.reduce((sum, table) => sum + table.rows, 0),
    collections: collections.length,
    documents: collections.reduce((sum, collection) => sum + collection.documents, 0),
    files: files.length,
    fileBytes: files.reduce((sum, file) => sum + file.size, 0)
  };
  const manifest = {
    format: "school-export-v1",
    school: { id: record.id, code: record.code, name: record.name },
    exportedAt,
    contents,
    postgres: tables,
    mongo: collections,
    files
  };
  await fs.promises.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  await fs.promises.writeFile(path.join(dir, "README.txt"), `${readme(manifest, contents)}\n`);
  return { manifest, contents };
};
