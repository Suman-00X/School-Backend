/* The in-process cache stays bounded (AUD-085), and password hashing meets OWASP's scrypt
   minimum while upgrading older hashes (AUD-087, AUD-169).

     node --test test/unit/common/memory-cache-password.test.js */
import "./offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { memoryStore } = await import("../../../src/common/cache/cache.js");
const { PARAMS, hashPassword, needsRehash, verifyPassword } = await import("../../../src/common/crypto/password.js");

describe("memory cache", () => {
  it("sweeps expired keys, even ones never read again", async () => {
    const store = memoryStore({ sweepMs: 0 });
    await store.set("gone", 1, -1);
    await store.increment("auth:attempts:unknown@x", -1);
    await store.set("kept", 2, 60);
    store.sweep();
    assert.equal(store.size(), 1);
    assert.equal(await store.get("kept"), 2);
  });

  it("drops the oldest keys past its size limit", async () => {
    const store = memoryStore({ maxEntries: 3, sweepMs: 0 });
    for (const key of ["a", "b", "c", "d"]) await store.set(key, key, 60);
    assert.equal(store.size(), 3);
    assert.equal(await store.get("a"), undefined);
    assert.equal(await store.get("d"), "d");
  });

  it("takes a count back without going below zero or starting a counter", async () => {
    const store = memoryStore({ sweepMs: 0 });
    await store.increment("n", 60);
    await store.increment("n", 60);
    await store.decrement("n");
    assert.equal((await store.increment("n", 60)).value, 2);
    await store.decrement("missing");
    assert.equal(await store.get("missing"), undefined);
  });
});

describe("password hashing", () => {
  it("uses scrypt N=2^14, r=8, p=5 and verifies", async () => {
    assert.deepEqual({ ...PARAMS }, { N: 16384, r: 8, p: 5 });
    const stored = await hashPassword("Sunrise2026");
    assert.match(stored, /^scrypt\$16384\$8\$5\$/);
    assert.equal(await verifyPassword("Sunrise2026", stored), true);
    assert.equal(await verifyPassword("Sunrise2027", stored), false);
    assert.equal(needsRehash(stored), false);
  });

  it("still accepts an older hash and asks for an upgrade", async () => {
    const { scryptSync, randomBytes } = await import("node:crypto");
    const salt = randomBytes(16);
    const hash = scryptSync("Sunrise2026", salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const old = ["scrypt", 32768, 8, 1, salt.toString("base64url"), hash.toString("base64url")].join("$");
    assert.equal(await verifyPassword("Sunrise2026", old), true);
    assert.equal(needsRehash(old), true);
  });

  it("refuses a stored hash with absurd parameters without running it", async () => {
    assert.equal(await verifyPassword("x", "scrypt$1073741824$8$1$AAAA$AAAA"), false);
    assert.equal(needsRehash("scrypt$1073741824$8$1$AAAA$AAAA"), true);
  });
});
