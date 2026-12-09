import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { copyController as controller } from "../controllers/copy.controller.js";
import { COPY_PERMISSIONS as can } from "../permissions/copy.permissions.js";
import { copyValidators as rules } from "../validators/copy.validator.js";
import { copyResponses as out } from "../validators/copy.responses.js";

/* /api/v1/library/books/:bookId/copies */
export const bookCopyRoutes = createRouter();

bookCopyRoutes.post(
  "/:bookId/copies",
  authorize(can.manage),
  validate(rules.addCopies),
  responds(out.forBook),
  controller.addCopies
);
bookCopyRoutes.get(
  "/:bookId/copies",
  authorize(can.read),
  validate(rules.listForBook),
  responds(out.forBook, { page: true }),
  controller.listForBook
);

/* /api/v1/library/copies */
export const copyRoutes = createRouter();

copyRoutes.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
copyRoutes.get("/:copyId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
copyRoutes.patch("/:copyId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
