import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { concessions, studentConcessions } from "../models/concession.schema.js";
import { FinanceStudentBrief } from "../../shared/validators/finance.responses.js";

/* What /api/v1/finance/concessions and /finance/concession-grants answer (AUD-174) */

/* A concession template with the fee heads it reduces (none: every head) */
export const Concession = named(
  "Concession",
  tableRow(concessions).extend({
    feeHeadIds: z.array(wire.id()),
    feeHeads: z.array(z.object({ id: wire.id(), name: z.string(), code: z.string() }))
  })
);

/* Templates as listed: grantCount, live grants in every year */
export const ConcessionWithGrants = named("ConcessionWithGrants", Concession.extend({ grantCount: z.number().int() }));

const grant = tableRow(studentConcessions).extend({
  concession: Concession,
  grantedByName: z.string().nullable()
});

export const ConcessionGrant = named("ConcessionGrant", grant.extend({ student: FinanceStudentBrief }));

/* Granting or revoking recalculates the student's unpaid invoices of that year (their numbers) */
export const ConcessionGrantChange = named(
  "ConcessionGrantChange",
  grant.extend({ studentName: z.string(), recalculatedInvoices: z.array(z.string()) })
);

export const concessionResponses = {
  one: ConcessionWithGrants,
  many: z.array(ConcessionWithGrants),
  grants: z.array(ConcessionGrant),
  grantChange: ConcessionGrantChange,
  removed: z.null()
};
