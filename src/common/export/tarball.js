import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

/* .tar.gz archives (POSIX ustar), written from a folder on disk and read back, with no
   dependency: school exports (AUD-038). Every entry is a regular file; folders are implied by
   the paths. Names longer than 100 bytes use the ustar prefix field (up to 155 more bytes);
   longer paths are refused. Readable by `tar -xzf` and every archive tool. */

const BLOCK = 512;

const octal = (value, length) => `${value.toString(8).padStart(length - 1, "0")}\0`;

/* "a/b/c.csv" -> { name, prefix } split at a "/" so that name <= 100 and prefix <= 155 bytes */
const splitName = file => {
  if (Buffer.byteLength(file) <= 100) return { name: file, prefix: "" };
  const parts = file.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    const prefix = parts.slice(0, i).join("/");
    const name = parts.slice(i).join("/");
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  throw new Error(`Path too long for the archive: ${file}`);
};

const header = (file, size, mtime) => {
  const { name, prefix } = splitName(file);
  const block = Buffer.alloc(BLOCK, 0);
  block.write(name, 0, 100, "utf8");
  block.write(octal(0o644, 8), 100, 8, "ascii");
  block.write(octal(0, 8), 108, 8, "ascii");
  block.write(octal(0, 8), 116, 8, "ascii");
  block.write(octal(size, 12), 124, 12, "ascii");
  block.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, "ascii");
  block.write("        ", 148, 8, "ascii");
  block.write("0", 156, 1, "ascii");
  block.write("ustar\0", 257, 6, "ascii");
  block.write("00", 263, 2, "ascii");
  block.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return block;
};

/* Every file under dir, relative, "/"-separated, sorted */
const filesUnder = async (dir, base = dir) => {
  const out = [];
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full, base)));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
};

async function* tarStream(dir, files) {
  for (const file of files) {
    const full = path.join(dir, ...file.split("/"));
    const { size, mtime } = await fs.promises.stat(full);
    yield header(file, size, mtime);
    for await (const chunk of fs.createReadStream(full)) yield chunk;
    const padding = (BLOCK - (size % BLOCK)) % BLOCK;
    if (padding) yield Buffer.alloc(padding, 0);
  }
  yield Buffer.alloc(BLOCK * 2, 0);
}

/* Write dir as a .tar.gz at outPath -> { files } */
export const writeTarGz = async (dir, outPath) => {
  const files = await filesUnder(dir);
  await pipeline(tarStream(dir, files), createGzip(), fs.createWriteStream(outPath));
  return { files: files.length };
};

/* Read a .tar.gz (a Buffer or a file path) -> Map<path, Buffer>. For tests and checks of
   small archives: everything is held in memory. */
export const readTarGz = async source => {
  const chunks = [];
  const input = Buffer.isBuffer(source) ? [source] : fs.createReadStream(source);
  await pipeline(input, createGunzip(), async function* collect(stream) {
    for await (const chunk of stream) chunks.push(chunk);
    yield* [];
  });
  const data = Buffer.concat(chunks);
  const files = new Map();
  let offset = 0;
  while (offset + BLOCK <= data.length) {
    const block = data.subarray(offset, offset + BLOCK);
    if (block.every(byte => byte === 0)) break;
    const field = (start, length) => block.toString("utf8", start, start + length).replace(/\0.*$/s, "");
    const name = field(0, 100);
    const prefix = field(345, 155);
    const size = parseInt(field(124, 12).trim() || "0", 8);
    offset += BLOCK;
    files.set(prefix ? `${prefix}/${name}` : name, data.subarray(offset, offset + size));
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  return files;
};
