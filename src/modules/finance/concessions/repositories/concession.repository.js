import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { concessionFeeHeads, concessions, studentConcessions } from "../models/concession.schema.js";

export const concessionRepository = {
  ...createRepository({ table: concessions, queryKey: "concessions", orderBy: asc(concessions.name) }),

  /* The fee heads a concession is limited to, replaced as a set (empty = every head) */
  replaceFeeHeads: async (tenantId, concessionId, feeHeadIds, { dbc = db } = {}) => {
    await dbc
      .delete(concessionFeeHeads)
      .where(and(eq(concessionFeeHeads.tenantId, tenantId), eq(concessionFeeHeads.concessionId, concessionId)));
    if (feeHeadIds.length) {
      await dbc.insert(concessionFeeHeads).values(feeHeadIds.map(feeHeadId => ({ tenantId, concessionId, feeHeadId })));
    }
  }
};

export const studentConcessionRepository = {
  ...createRepository({
    table: studentConcessions,
    queryKey: "studentConcessions",
    orderBy: asc(studentConcessions.createdAt)
  }),

  /* Live grants per concession, every year: Map concessionId -> count */
  countsByConcession: async (tenantId, concessionIds, { dbc = db } = {}) =>
    concessionIds.length
      ? new Map(
          (
            await dbc
              .select({ concessionId: studentConcessions.concessionId, grants: count() })
              .from(studentConcessions)
              .where(scoped(studentConcessions, tenantId, inArray(studentConcessions.concessionId, concessionIds)))
              .groupBy(studentConcessions.concessionId)
          ).map(row => [row.concessionId, row.grants])
        )
      : new Map()
};

describeDuplicates({
  concessions_tenant_name_uq: ({ name }) => `A concession named ${name} already exists`
});
