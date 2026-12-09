import { ok } from "../../../../common/http/responses.js";
import { myTransportService } from "../services/myTransport.service.js";
import { plural } from "../../../../common/utils/format.util.js";

export const myTransportController = {
  forMe: async (req, res) => {
    const entries = await myTransportService.forMe(req.context);
    const riding = entries.filter(entry => entry.transport).length;
    return ok(
      res,
      entries,
      `${riding} of ${plural(entries.length, "student")} ${riding === 1 ? "uses" : "use"} school transport`
    );
  }
};
