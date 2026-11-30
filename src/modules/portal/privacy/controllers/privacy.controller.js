import { created, ok } from "../../../../common/http/responses.js";
import { consentService } from "../../../privacy/consents/index.js";
import { noticeService } from "../../../privacy/notices/index.js";
import { privacySettingsService } from "../../../privacy/settings/index.js";
import { subjectDataHtml, subjectDataService } from "../../../privacy/subject-data/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

export const portalPrivacyController = {
  /* The notice in force (or the school's unpublished template) and whether I acknowledged it */
  me: async (req, res) =>
    ok(
      res,
      {
        ...(await noticeService.forMe(req.context)),
        contact: await privacySettingsService.contact(req.context.tenantId)
      },
      "Privacy retrieved successfully"
    ),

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
  },

  myData: async (req, res) =>
    send(
      res,
      req.query.format,
      "my-data",
      "The data the school holds about me",
      await subjectDataService.forMe(req.context)
    ),

  childData: async (req, res) => {
    await studentAccess.assert(req.context, req.params.studentId);
    const data = await subjectDataService.forStudent(req.context, req.params.studentId);
    return send(
      res,
      req.query.format,
      `data-${data.profile.studentCode}`,
      "The data the school holds about the student",
      data
    );
  },

  request: async (req, res) => {
    if (req.body.studentId) await studentAccess.assert(req.context, req.body.studentId);
    const result = await subjectDataService.request(req.context, req.body);
    res.locals.entityId = result.ticketId;
    return created(res, result, `Request sent as ticket ${result.ticketNumber}`);
  }
};

/* The API's JSON, or a file to save (json, or a readable html page) */
const send = (res, format, name, title, data) => {
  if (!format) return ok(res, data, "Data retrieved successfully");
  res.setHeader("Content-Disposition", `attachment; filename="${name}.${format}"`);
  res.setHeader("Cache-Control", "no-store");
  if (format === "html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.send(subjectDataHtml(title, data));
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.send(JSON.stringify(data, null, 2));
};
