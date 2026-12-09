/* A per-provider send rate (AUD-080): at most perSecond messages a second from this process,
   spaced evenly; a send over the rate waits for its turn. 0: no limit. Each worker process has
   its own, so the provider sees up to perSecond x worker processes. */
export const rateLimiter = (perSecond, { now = Date.now, sleep } = {}) => {
  if (!perSecond) return async () => 0;
  const gapMs = 1000 / perSecond;
  const wait = sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let nextAt = 0;
  /* -> the ms this send waited */
  return async () => {
    const current = now();
    const at = Math.max(current, nextAt);
    nextAt = at + gapMs;
    if (at > current) await wait(at - current);
    return at - current;
  };
};

/* send(message) -> the same function, waiting for its turn under the rate */
export const rateLimited = (perSecond, send) => {
  const turn = rateLimiter(perSecond);
  return async message => {
    await turn();
    return send(message);
  };
};
