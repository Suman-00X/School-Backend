import { ok, paginated } from "../../../../common/http/responses.js";
import { behaviourFollowUpService } from "../services/behaviourFollowUp.service.js";

const UPDATED = { DONE: "Follow-up marked done", CANCELLED: "Follow-up cancelled", OPEN: "Follow-up reopened" };

export const behaviourFollowUpController = {
  list: async (req, res) =>
    paginated(res, await behaviourFollowUpService.list(req.context, req.query), "Follow-ups retrieved successfully"),

  assignees: async (req, res) =>
    ok(
      res,
      await behaviourFollowUpService.assignees(req.context),
      "Staff who can take follow-ups retrieved successfully"
    ),

  update: async (req, res) =>
    ok(
      res,
      await behaviourFollowUpService.update(req.context, req.params.followUpId, req.body),
      UPDATED[req.body.status] ?? "Follow-up updated"
    )
};
