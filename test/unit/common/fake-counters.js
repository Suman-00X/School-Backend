/* An in-memory stand-in for the serial_counters table, shaped like the drizzle calls in
   common/sequences/sequence.service.js (passed as { dbc }), so sequence numbers and the codes
   built on them are tested without a database.

   The upserts are simulated by what they do in SQL:
   - insert(seq: n) on a new (tenant, scope): the row starts at n
   - onConflictDoUpdate({ set: { seq: <sql> } }): seq + n (nextSequence inserts 1 and adds 1,
     takeSequenceRange inserts count and adds count)
   - onConflictDoUpdate({ set: { seq: <number> } }): seq = number (setSequence)
   - onConflictDoNothing(): keep the row
   - select … for("update"): the current row */
export const fakeCounters = () => {
  const rows = new Map();
  const log = [];
  const keyOf = ({ tenantId, scope }) => `${tenantId}|${scope}`;

  const insertChain = () => {
    let inserted;
    const chain = {
      values: values => {
        inserted = values;
        log.push(["insert", { ...values }]);
        return chain;
      },
      onConflictDoUpdate: ({ set }) => {
        const key = keyOf(inserted);
        if (!rows.has(key)) rows.set(key, inserted.seq);
        else rows.set(key, typeof set.seq === "number" ? set.seq : rows.get(key) + inserted.seq);
        return { returning: async () => [{ seq: rows.get(key) }] };
      },
      onConflictDoNothing: async () => {
        if (!rows.has(keyOf(inserted))) rows.set(keyOf(inserted), inserted.seq);
      }
    };
    return chain;
  };

  let lockedScope = null;
  const dbc = {
    insert: () => insertChain(),
    select: () => ({
      from: () => ({
        where: () => ({
          for: async mode => {
            log.push(["lock", mode]);
            return [{ seq: rows.get(lockedScope) }];
          }
        })
      })
    })
  };

  return {
    dbc,
    log,
    /* lockSequence's WHERE is a drizzle condition; say which row it means */
    willLock: (tenantId, scope) => {
      lockedScope = keyOf({ tenantId, scope });
    },
    seq: (tenantId, scope) => rows.get(keyOf({ tenantId, scope }))
  };
};
