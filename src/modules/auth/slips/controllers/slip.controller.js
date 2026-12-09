import { created } from "../../../../common/http/responses.js";
import { deliverSession } from "../../shared/utils/refreshCookie.util.js";
import { clientInfo } from "../../shared/utils/request.util.js";
import { slipService } from "../services/slip.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const slipController = {
  issue: async (req, res) => {
    const result = await slipService.issue(req.context, req.body);
    const skipped = result.skipped.length ? `, ${result.skipped.length} skipped` : "";
    return created(
      res,
      result,
      `${plural(result.slips.length, "first sign-in slip")} ready to print${skipped}. The codes are shown only now.`
    );
  },

  spend: async (req, res) => {
    const session = await slipService.spend(req.body, clientInfo(req));
    return created(
      res,
      deliverSession(req, res, session),
      `Password set. Signed in as ${session.user.firstName} ${session.user.lastName}`
    );
  }
};
