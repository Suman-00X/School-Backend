import { created, ok, paginated } from "../../../../common/http/responses.js";
import { consentService } from "../services/consent.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const consentController = {
  forStudent: async (req, res) =>
    ok(res, await consentService.forStudent(req.context, req.query.studentId), "Consents retrieved successfully"),

  record: async (req, res) => {
    const result = await consentService.record(req.context, req.body);
    res.locals.entityId = req.body.studentId;
    return created(res, result, `${plural(req.body.consents.length, "consent decision")} recorded`);
  },

  overview: async (req, res) =>
    paginated(res, await consentService.overview(req.context, req.query), "Consent status retrieved successfully")
};
