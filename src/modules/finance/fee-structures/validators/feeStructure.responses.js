import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { feeStructureItems, feeStructures } from "../models/feeStructure.schema.js";
import { PlanInstallment } from "../../installment-plans/validators/installmentPlan.responses.js";

/* What /api/v1/finance/fee-structures answers (AUD-174) */
const FeeHeadRef = z.object({ id: wire.id(), name: z.string(), code: z.string() });

export const FeeStructure = named(
  "FeeStructure",
  tableRow(feeStructures).extend({
    items: z.array(tableRow(feeStructureItems).extend({ feeHead: FeeHeadRef })),
    /* null: every class */
    class: z.object({ id: wire.id(), className: z.string() }).nullable(),
    /* TRANSPORT and HOSTEL structures: the fee head they charge */
    feeHead: FeeHeadRef.nullable(),
    lateFeeRule: z.object({ id: wire.id(), name: z.string() }).nullable(),
    /* The annual total (CLASS structures; the stop or room sets the others' monthly amount) */
    totalAmount: wire.money().nullable(),
    defaultInstallmentPlanId: wire.id().nullable(),
    /* The plans it offers, default first */
    installmentPlans: z.array(
      z.object({
        id: wire.id(),
        name: z.string(),
        academicYearId: wire.id(),
        installments: z.array(PlanInstallment),
        isDefault: z.boolean()
      })
    ),
    /* Invoices have been issued from it: its items are frozen and it cannot be removed */
    inUse: z.boolean()
  })
);

export const feeStructureResponses = { one: FeeStructure, many: z.array(FeeStructure), removed: z.null() };
