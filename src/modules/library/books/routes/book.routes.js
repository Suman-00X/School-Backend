import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { bookController as controller } from "../controllers/book.controller.js";
import { BOOK_PERMISSIONS as can } from "../permissions/book.permissions.js";
import { bookValidators as rules } from "../validators/book.validator.js";
import { bookResponses as out } from "../validators/book.responses.js";

/* /api/v1/library/books: the catalogue as librarians manage it */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:bookId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:bookId", authorize(can.manage), validate(rules.update), responds(out.one), controller.update);
router.delete("/:bookId", authorize(can.manage), validate(rules.remove), responds(out.removed), controller.remove);

/* /api/v1/library/catalogue: the public catalogue (every role) */
export const catalogueRoutes = createRouter();

catalogueRoutes.get(
  "/",
  authorize(can.browse),
  validate(rules.catalogue),
  responds(out.catalogue, { page: true }),
  controller.catalogue
);
catalogueRoutes.get(
  "/:bookId",
  authorize(can.browse),
  validate(rules.catalogueEntry),
  responds(out.catalogueEntry),
  controller.catalogueEntry
);

export default router;
