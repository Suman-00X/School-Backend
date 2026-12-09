import { createCrudController } from "../../../../common/crud/crudController.js";
import { created, ok, paginated } from "../../../../common/http/responses.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { concessionService } from "../services/concession.service.js";
import { plural } from "../../../../common/utils/format.util.js";

const crud = createCrudController(concessionService, {
  singular: "Concession",
  plural: "Concessions",
  idParam: "concessionId"
});

/* "Sibling (10%)", "Merit (₹5,000.00 a year)"; money: the school's (D-90) */
const describe = ({ name, concessionType, value }, money) =>
  `${name} (${concessionType === "PERCENT" ? `${value}%` : `${money(value)} a year`})`;

const recalculated = invoices =>
  invoices.length ? `. ${plural(invoices.length, "unpaid invoice")} recalculated: ${invoices.join(", ")}` : "";

export const concessionController = {
  ...crud,

  grant: async (req, res) => {
    const grant = await concessionService.grant(req.context, req.body);
    return created(
      res,
      grant,
      `${describe(grant.concession, (await schoolFormat(req.context.tenantId)).money)} granted to ${grant.studentName}${recalculated(grant.recalculatedInvoices)}`
    );
  },

  listGrants: async (req, res) =>
    paginated(
      res,
      await concessionService.listGrants(req.context, req.query),
      "Concession grants retrieved successfully"
    ),

  revoke: async (req, res) => {
    const grant = await concessionService.revoke(req.context, req.params.grantId);
    return ok(
      res,
      grant,
      `${grant.concession.name} revoked for ${grant.studentName}${recalculated(grant.recalculatedInvoices)}`
    );
  }
};
