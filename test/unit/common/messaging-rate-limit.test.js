/* Per-provider send rate (AUD-080): sends over the rate wait their turn, evenly spaced.

     node --test test/unit/common/messaging-rate-limit.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rateLimiter } from "../../../src/common/messaging/rateLimit.js";

/* A clock that only moves when a send sleeps */
const fakeClock = () => {
  let time = 1_000_000;
  const slept = [];
  return {
    now: () => time,
    sleep: async ms => {
      slept.push(ms);
      time += ms;
    },
    slept
  };
};

describe("messaging rate limit", () => {
  it("spaces sends at the rate and lets the first go at once", async () => {
    const clock = fakeClock();
    const turn = rateLimiter(10, clock);
    const waits = [];
    for (let i = 0; i < 4; i++) waits.push(await turn());
    assert.deepEqual(waits, [0, 100, 100, 100]);
  });

  it("queues concurrent sends one gap apart", async () => {
    const clock = fakeClock();
    const turn = rateLimiter(4, { now: clock.now, sleep: async () => {} });
    const waits = await Promise.all([turn(), turn(), turn()]);
    assert.deepEqual(waits, [0, 250, 500]);
  });

  it("does not wait after a quiet spell, and 0 means no limit", async () => {
    let time = 0;
    const turn = rateLimiter(2, { now: () => time, sleep: async () => {} });
    assert.equal(await turn(), 0);
    time += 5000;
    assert.equal(await turn(), 0);
    const unlimited = rateLimiter(0);
    assert.deepEqual(await Promise.all([unlimited(), unlimited(), unlimited()]), [0, 0, 0]);
  });
});
