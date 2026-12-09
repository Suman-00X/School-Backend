import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { homeController as controller } from "../controllers/home.controller.js";
import { HOME_PERMISSIONS as can } from "../permissions/home.permissions.js";
import { homeResponses as out } from "../validators/home.responses.js";

/* /api/v1/me: the home page */
const router = createRouter();

/* The home cards' counts in one read, only those the caller may see. Year-bound counts
   (sections, fee structures, overdue invoices) are for X-Academic-Year-Id, else the current year. */
router.get("/home-counts", authorize(can.counts), responds(out.counts), controller.counts);

export default router;
