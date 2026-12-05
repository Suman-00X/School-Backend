import { asc, inArray } from "drizzle-orm";
import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { createRepository } from "../../../../common/database/repository.js";
import { transportFeeSlabs as slabs } from "../models/feeSlab.schema.js";

const base = createRepository({ table: slabs, queryKey: "transportFeeSlabs", orderBy: asc(slabs.monthlyFee) });

export const feeSlabRepository = {
  ...base,
  findManyByIds: (tenantId, ids, options = {}) =>
    ids.length ? base.findMany(tenantId, { ...options, conditions: [inArray(slabs.id, ids)] }) : []
};

describeDuplicates({
  transport_fee_slabs_tenant_name_uq: ({ name }) => `A fee slab named ${name} already exists`
});
