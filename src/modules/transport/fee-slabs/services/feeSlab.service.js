import { db } from "../../../../common/database/postgres.js";
import { conflict, notFound } from "../../../../common/http/errors.js";
import { feeSlabRepository } from "../repositories/feeSlab.repository.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Active stops priced by each slab -> Map(slabId -> count) */
const stopCounts = async (ctx, slabIds) => {
  if (!slabIds.length) return new Map();
  const rows = await db.query.transportRouteStops.findMany({
    where: (stop, { and, eq: equals, inArray }) =>
      and(equals(stop.tenantId, ctx.tenantId), equals(stop.isActive, true), inArray(stop.feeSlabId, slabIds)),
    columns: { feeSlabId: true }
  });
  const counts = new Map();
  for (const row of rows) counts.set(row.feeSlabId, (counts.get(row.feeSlabId) ?? 0) + 1);
  return counts;
};

const withStops = async (ctx, slabs) => {
  const counts = await stopCounts(
    ctx,
    slabs.map(slab => slab.id)
  );
  return slabs.map(slab => ({ ...slab, stops: counts.get(slab.id) ?? 0 }));
};

export const feeSlabService = {
  /* Cheapest first, with how many stops each prices */
  list: async (ctx, { page, limit }) => {
    const result = await feeSlabRepository.list(ctx.tenantId, { page, limit });
    return { ...result, rows: await withStops(ctx, result.rows) };
  },

  create: (ctx, data) => feeSlabRepository.create(ctx.tenantId, data),

  update: async (ctx, feeSlabId, changes) => {
    const slab = await feeSlabRepository.update(ctx.tenantId, feeSlabId, changes);
    if (!slab) throw notFound("Fee slab");
    return (await withStops(ctx, [slab]))[0];
  },

  /* Refused while a stop is priced by it */
  remove: async (ctx, feeSlabId) => {
    const slab = await feeSlabRepository.findById(ctx.tenantId, feeSlabId);
    if (!slab) throw notFound("Fee slab");
    const used = (await stopCounts(ctx, [feeSlabId])).get(feeSlabId);
    if (used)
      throw conflict(
        `${plural(used, "stop")} ${used === 1 ? "is" : "are"} priced by ${slab.name}; move ${used === 1 ? "it" : "them"} to another slab or their own fee first`
      );
    await feeSlabRepository.softDelete(ctx.tenantId, feeSlabId);
    return slab;
  },

  /* For route stops: every id refers to a slab of the school */
  allExist: async (ctx, ids, { dbc } = {}) =>
    (await feeSlabRepository.findManyByIds(ctx.tenantId, [...new Set(ids)], { dbc })).length === new Set(ids).size
};
