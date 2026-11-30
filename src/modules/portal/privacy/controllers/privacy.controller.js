import { ok } from "../../../../common/http/responses.js";
import { consentService } from "../../../privacy/consents/index.js";
import { noticeService } from "../../../privacy/notices/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

export const portalPrivacyController = {
  /* The notice in force (or the school's unpublished template) and whether I acknowledged it */
  me: async (req, res) => ok(res, await noticeService.forMe(req.context), "Privacy retrieved successfully"),

  acknowledge: async (req, res) => {
    res.locals.entityId = req.body.noticeId;
    return ok(res, await noticeService.acknowledge(req.context, req.body.noticeId), "Privacy notice acknowledged");
  },

  consents: async (req, res) => {
    await studentAccess.assert(req.context, req.params.studentId);
    return ok(
      res,
      await consentService.forParent(req.context, req.params.studentId),
      "Consents retrieved successfully"
    );
  },

  changeConsent: async (req, res) => {
    const { studentId, purpose } = req.params;
    await studentAccess.assert(req.context, studentId);
    const consents = await consentService.changeByParent(req.context, studentId, purpose, req.body);
    const now = consents.find(c => c.purpose === purpose);
    return ok(res, consents, `${now.label}: ${now.status === "GIVEN" ? "consent given" : "consent withdrawn"}`);
  }
};
