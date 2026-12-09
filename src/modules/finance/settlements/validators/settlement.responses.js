import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { gatewaySettlements } from "../models/gatewaySettlement.schema.js";

/* What /api/v1/finance/settlements answers (AUD-174): money the gateway paid into the bank */
export const GatewaySettlement = named("GatewaySettlement", tableRow(gatewaySettlements));

export const GatewaySettlementRow = named(
  "GatewaySettlementRow",
  GatewaySettlement.extend({
    /* The journal entry that moved it to the bank */
    journalEntry: z.object({ id: wire.id(), entryNumber: z.string(), entryDate: wire.date() }).nullable()
  })
);

export const SettlementImport = named(
  "SettlementImport",
  z.object({
    from: wire.dateTime(),
    to: wire.dateTime(),
    /* Processed payouts in the window */
    found: z.number().int(),
    imported: z.number().int(),
    alreadyImported: z.number().int(),
    /* Not yet paid out: picked up by a later import */
    notYetProcessed: z.number().int(),
    settlements: z.array(GatewaySettlement)
  })
);

export const settlementResponses = { many: z.array(GatewaySettlementRow), imported: SettlementImport };
