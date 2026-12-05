import { eq, inArray, or, sql } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { conflict } from "../../../../common/http/errors.js";
import { feeHeads } from "../models/feeHead.schema.js";
import { feeHeadRepository } from "../repositories/feeHead.repository.js";

const base = createCrudService(feeHeadRepository, { entity: "Fee head" });

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/* "2 fee structures and 14 invoices" (only the kinds that use it) */
const describeUsage = ({ structures, concessions, invoices }) => {
  const parts = [
    structures && plural(structures, "fee structure"),
    concessions && plural(concessions, "concession"),
    invoices && plural(invoices, "invoice")
  ].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
};

const isUsed = usage => Boolean(usage && (usage.structures || usage.concessions || usage.invoices));

/* inUse: a fee structure, concession or invoice names it, so it cannot be removed */
const withUsage = async (ctx, rows) => {
  const usage = await feeHeadRepository.usage(
    ctx.tenantId,
    rows.map(row => row.id)
  );
  return rows.map(row => ({ ...row, inUse: isUsed(usage.get(row.id)) }));
};

export const feeHeadService = {
  ...base,

  list: async (ctx, query) => {
    const result = await base.list(ctx, query);
    return { ...result, rows: await withUsage(ctx, result.rows) };
  },

  getById: async (ctx, id) => (await withUsage(ctx, [await base.getById(ctx, id)]))[0],

  create: async (ctx, data) => ({ ...(await base.create(ctx, data)), inUse: false }),

  /* Only while nothing uses it: structures, concessions and invoices keep naming their heads */
  remove: async (ctx, id) => {
    const feeHead = await base.getById(ctx, id);
    const usage = (await feeHeadRepository.usage(ctx.tenantId, [id])).get(id);
    if (isUsed(usage)) {
      throw conflict(`${feeHead.name} is used by ${describeUsage(usage)}; it can no longer be removed`);
    }
    return base.remove(ctx, id);
  },

  /* For other submodules: true when every id is an active fee head */
  allExist: async (ctx, ids) => {
    const unique = [...new Set(ids)];
    return (await feeHeadRepository.count(ctx.tenantId, [inArray(feeHeads.id, unique)])) === unique.length;
  },

  findById: (ctx, id) => feeHeadRepository.findById(ctx.tenantId, id),

  /* For other submodules: the fee head the system bills something under (previous dues),
     found by its code or name, else created ({ dbc } inside the caller's transaction) */
  ensure: async (ctx, { code, name, description }, { dbc } = {}) => {
    const found = await feeHeadRepository.findOne(
      ctx.tenantId,
      [or(eq(feeHeads.code, code), eq(sql`lower(${feeHeads.name})`, name.toLowerCase()))],
      { dbc }
    );
    return found ?? feeHeadRepository.create(ctx.tenantId, { code, name, description }, { dbc });
  }
};
