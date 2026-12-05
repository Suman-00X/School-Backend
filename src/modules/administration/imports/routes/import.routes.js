import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { uploadFile } from "../../../../common/http/upload.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { importController as controller } from "../controllers/import.controller.js";
import { IMPORT_DEFINITIONS } from "../definitions/index.js";
import { IMPORT_PERMISSIONS as can, IMPORT_TYPE_PERMISSIONS } from "../permissions/import.permissions.js";
import { importValidators as rules, uploadValidator } from "../validators/import.validator.js";

const CSV_TYPES = ["text/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"];

/* /api/v1/administration/imports */
const router = createRouter();

router.get("/types", authorize(can.read), controller.types);

/* Per kind: /students, /staff… (template download, upload) */
for (const definition of IMPORT_DEFINITIONS) {
  const permission = IMPORT_TYPE_PERMISSIONS[definition.permission];
  router.get(`/${definition.slug}/template`, authorize(permission), controller.template(definition));
  router.post(
    `/${definition.slug}`,
    authorize(permission),
    uploadFile("file", { allowed: CSV_TYPES, maxBytes: 5 * 1024 * 1024 }),
    validate(uploadValidator(definition)),
    controller.upload(definition)
  );
}

router.get("/", authorize(can.read), validate(rules.list), controller.list);
router.get("/:importId", authorize(can.read), validate(rules.getById), controller.getById);
router.patch("/:importId", authorize(can.run), validate(rules.updateMapping), controller.updateMapping);
router.post("/:importId/dry-run", authorize(can.run), validate(rules.getById), controller.dryRun);
router.post("/:importId/start", authorize(can.run), validate(rules.getById), controller.start);
router.post("/:importId/invitations", authorize(can.run), validate(rules.getById), controller.sendInvitations);
/* Cancel an import being mapped, or delete a finished one with what is left of it */
router.delete("/:importId", authorize(can.run), validate(rules.getById), controller.remove);

export default router;
