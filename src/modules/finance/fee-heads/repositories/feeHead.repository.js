import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { and, asc, countDistinct, eq, inArray } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { concessionFeeHeads, concessions } from "../../concessions/models/concession.schema.js";
import { feeStructureItems, feeStructures } from "../../fee-structures/models/feeStructure.schema.js";
import { invoiceLines } from "../../invoices/models/invoice.schema.js";
import { feeHeads } from "../models/feeHead.schema.js";

/* Per fee head: Map feeHeadId -> count, from a grouped query */
const countsBy = async query => new Map((await query).map(row => [row.feeHeadId, row.count]));

export const feeHeadRepository = {
  ...createRepository({
    table: feeHeads,
    queryKey: "feeHeads",
    orderBy: asc(feeHeads.name)
  }),

  /* What uses each fee head: live fee structures and concessions that name it, and invoices
     (cancelled ones too) with a line for it -> Map feeHeadId -> { structures, concessions, invoices } */
  usage: async (tenantId, feeHeadIds, { dbc = db } = {}) => {
    if (!feeHeadIds.length) return new Map();
    const [structures, limited, invoiced] = await Promise.all([
      countsBy(
        dbc
          .select({ feeHeadId: feeStructureItems.feeHeadId, count: countDistinct(feeStructures.id) })
          .from(feeStructureItems)
          .innerJoin(feeStructures, eq(feeStructures.id, feeStructureItems.feeStructureId))
          .where(and(scoped(feeStructures, tenantId), inArray(feeStructureItems.feeHeadId, feeHeadIds)))
          .groupBy(feeStructureItems.feeHeadId)
      ),
      countsBy(
        dbc
          .select({ feeHeadId: concessionFeeHeads.feeHeadId, count: countDistinct(concessions.id) })
          .from(concessionFeeHeads)
          .innerJoin(concessions, eq(concessions.id, concessionFeeHeads.concessionId))
          .where(and(scoped(concessions, tenantId), inArray(concessionFeeHeads.feeHeadId, feeHeadIds)))
          .groupBy(concessionFeeHeads.feeHeadId)
      ),
      countsBy(
        dbc
          .select({ feeHeadId: invoiceLines.feeHeadId, count: countDistinct(invoiceLines.invoiceId) })
          .from(invoiceLines)
          .where(scoped(invoiceLines, tenantId, inArray(invoiceLines.feeHeadId, feeHeadIds)))
          .groupBy(invoiceLines.feeHeadId)
      )
    ]);
    return new Map(
      feeHeadIds.map(id => [
        id,
        { structures: structures.get(id) ?? 0, concessions: limited.get(id) ?? 0, invoices: invoiced.get(id) ?? 0 }
      ])
    );
  }
};

describeDuplicates({
  fee_heads_tenant_code_uq: ({ code }) => `A fee head with code ${code} already exists`,
  fee_heads_tenant_name_uq: ({ name }) => `A fee head named ${name} already exists`
});
