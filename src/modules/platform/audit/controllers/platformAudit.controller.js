import { paginated } from "../../../../common/http/responses.js";
import { platformAudit } from "../services/platformAudit.service.js";

export const platformAuditController = {
  list: async (req, res) => {
    const { schoolId, ...filters } = req.query;
    return paginated(res, await platformAudit.list({ ...filters, tenantId: schoolId }), "Platform audit trail");
  }
};
