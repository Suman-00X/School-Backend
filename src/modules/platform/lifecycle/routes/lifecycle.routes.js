import { createRouter } from "../../../../common/http/router.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { lifecycleController as controller } from "../controllers/lifecycle.controller.js";
import { lifecycleValidators as rules } from "../validators/lifecycle.validator.js";

/* /api/v1/platform/schools/:schoolId/… (system admins only; see platform/index.js):
   suspend and resume, export, delete (two steps), re-code */
export const lifecycleRoutes = createRouter();

lifecycleRoutes.post("/:schoolId/suspension", validate(rules.suspend), controller.suspend);
lifecycleRoutes.delete("/:schoolId/suspension", validate(rules.school), controller.resume);

lifecycleRoutes.post("/:schoolId/exports", validate(rules.school), controller.requestExport);
lifecycleRoutes.get("/:schoolId/exports", validate(rules.school), controller.listExports);
lifecycleRoutes.get("/:schoolId/exports/:exportId", validate(rules.exportItem), controller.getExport);
lifecycleRoutes.post("/:schoolId/exports/:exportId/download-link", validate(rules.exportItem), controller.downloadLink);

lifecycleRoutes.post("/:schoolId/deletion", validate(rules.requestDeletion), controller.requestDeletion);
lifecycleRoutes.delete("/:schoolId/deletion", validate(rules.school), controller.cancelDeletion);

lifecycleRoutes.put("/:schoolId/code", validate(rules.recode), controller.recode);

/* /api/v1/platform/deleted-schools: the tombstones */
export const tombstoneRoutes = createRouter();
tombstoneRoutes.get("/", controller.tombstones);
