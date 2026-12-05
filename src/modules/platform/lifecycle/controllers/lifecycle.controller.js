import { accepted, created, ok } from "../../../../common/http/responses.js";
import { clientOf } from "../../shared/utils/client.util.js";
import { deletionService } from "../services/deletion.service.js";
import { exportService } from "../services/export.service.js";
import { recodeService } from "../services/recode.service.js";
import { suspensionService } from "../services/suspension.service.js";

const date = value => new Date(value).toISOString().slice(0, 10);

export const lifecycleController = {
  suspend: async (req, res) => {
    const school = await suspensionService.suspend(req.systemAdmin, req.params.schoolId, req.body, clientOf(req));
    return ok(res, school, `${school.name} is suspended. Its users can no longer sign in.`);
  },

  resume: async (req, res) => {
    const school = await suspensionService.resume(req.systemAdmin, req.params.schoolId, clientOf(req));
    return ok(res, school, `${school.name} is active again`);
  },

  requestExport: async (req, res) => {
    const item = await exportService.request(req.systemAdmin, req.params.schoolId, clientOf(req));
    return accepted(res, item, "The export is being made. It appears in the list when it is ready.");
  },

  listExports: async (req, res) => ok(res, await exportService.list(req.params.schoolId), "Exports"),

  getExport: async (req, res) => ok(res, await exportService.get(req.params.schoolId, req.params.exportId), "Export"),

  downloadLink: async (req, res) => {
    const link = await exportService.downloadLink(
      req.systemAdmin,
      req.params.schoolId,
      req.params.exportId,
      clientOf(req)
    );
    return created(res, link, "Download link ready; it works for a few minutes");
  },

  requestDeletion: async (req, res) => {
    const school = await deletionService.request(req.systemAdmin, req.params.schoolId, req.body, clientOf(req));
    return ok(
      res,
      school,
      `${school.name} will be deleted on ${date(school.deletion.dueAt)}. Until then the deletion can be cancelled.`
    );
  },

  cancelDeletion: async (req, res) => {
    const school = await deletionService.cancel(req.systemAdmin, req.params.schoolId, clientOf(req));
    return ok(res, school, `The deletion of ${school.name} is cancelled. The school stays suspended.`);
  },

  recode: async (req, res) => {
    const school = await recodeService.recode(req.systemAdmin, req.params.schoolId, req.body, clientOf(req));
    return ok(res, school, `${school.name} now signs in with code ${school.code}`);
  },

  tombstones: async (req, res) => ok(res, await deletionService.tombstones(), "Deleted schools")
};
