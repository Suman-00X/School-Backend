import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import env from "../config/env.config.js";

/* Password hashing with scrypt (memory-hard, built into Node; no native dependency).
   Stored as "scrypt$<N>$<r>$<p>$<salt>$<hash>" so parameters can be raised later:
   needsRehash() tells the sign-in flows to re-hash with the current parameters, so older
   hashes are upgraded at the next successful sign-in (no migration).

   Parameters (AUD-169): N=2^14, r=8, p=5, one of the equivalent settings OWASP's Password
   Storage Cheat Sheet lists as the minimum. 16 MiB per hash (half of the earlier N=2^15),
   about 2.5 times its CPU work.

   Every hash runs on Node's thread pool (UV_THREADPOOL_SIZE, 4 by default). At most
   PASSWORD_HASH_CONCURRENCY hashes run at once in this process (AUD-087), the rest wait
   their turn, so a morning wave of sign-ins never takes every thread from file, DNS and
   compression work, and memory stays bounded at concurrency x 16 MiB. */

const scryptAsync = promisify(scrypt);
export const PARAMS = Object.freeze({ N: 2 ** 14, r: 8, p: 5 });
const KEY_LENGTH = 32;
const maxmem = params => 256 * params.N * params.r;

/* A small FIFO semaphore around every scrypt run */
let running = 0;
const waiting = [];
const limited = async run => {
  if (running >= env.auth.passwordHashConcurrency) await new Promise(resolve => waiting.push(resolve));
  running++;
  try {
    return await run();
  } finally {
    running--;
    waiting.shift()?.();
  }
};
const derive = (password, salt, length, params) =>
  limited(() =>
    scryptAsync(String(password).normalize("NFKC"), salt, length, {
      N: params.N,
      r: params.r,
      p: params.p,
      maxmem: maxmem(params)
    })
  );

export const hashPassword = async password => {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, KEY_LENGTH, PARAMS);
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64url"), hash.toString("base64url")].join("$");
};

/* Stored hashes from outside (a database) are trusted only within these bounds, so a
   tampered row cannot make one check cost gigabytes */
const sane = ({ N, r, p }) =>
  Number.isInteger(N) && N >= 2 && N <= 2 ** 20 && (N & (N - 1)) === 0 && r >= 1 && r <= 32 && p >= 1 && p <= 16;

const parse = stored => {
  const [scheme, N, r, p, salt, hash] = String(stored ?? "").split("$");
  if (scheme !== "scrypt" || !hash) return null;
  const parsed = {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    salt: Buffer.from(salt, "base64url"),
    hash: Buffer.from(hash, "base64url")
  };
  return sane(parsed) ? parsed : null;
};

/* Constant-time comparison. A missing or malformed hash still costs one scrypt run at the
   current parameters, so response times do not reveal whether an account exists. */
const DUMMY = { ...PARAMS, salt: Buffer.alloc(16), hash: Buffer.alloc(KEY_LENGTH) };
export const verifyPassword = async (password, stored) => {
  const parsed = parse(stored);
  const { salt, hash, ...params } = parsed ?? DUMMY;
  const candidate = await derive(password, salt, hash.length, params);
  return Boolean(parsed) && timingSafeEqual(candidate, hash);
};

export const needsRehash = stored => {
  const parsed = parse(stored);
  return !parsed || parsed.N !== PARAMS.N || parsed.r !== PARAMS.r || parsed.p !== PARAMS.p;
};
