import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { behaviourFollowUpService } from "../services/behaviourFollowUp.service.js";
import { behaviourRemarkService } from "../services/behaviourRemark.service.js";
import { behaviourTrendsService } from "../services/behaviourTrends.service.js";

export const behaviourRemarkController = {
  create: async (req, res) =>
    created(res, await behaviourRemarkService.create(req.context, req.body), "Behaviour remark recorded"),

  list: async (req, res) =>
    paginated(
      res,
      await behaviourRemarkService.list(req.context, req.query),
      "Behaviour remarks retrieved successfully"
    ),

  summary: async (req, res) =>
    ok(
      res,
      await behaviourRemarkService.summary(req.context, req.params.studentId),
      "Behaviour summary retrieved successfully"
    ),

  /* With its follow-ups and staff notes */
  getById: async (req, res) =>
    ok(
      res,
      await behaviourFollowUpService.detail(req.context, req.params.remarkId),
      "Behaviour remark retrieved successfully"
    ),

  update: async (req, res) =>
    ok(
      res,
      await behaviourRemarkService.update(req.context, req.params.remarkId, req.body),
      "Behaviour remark updated; parents will be asked to acknowledge it again"
    ),

  remove: async (req, res) => {
    await behaviourRemarkService.remove(req.context, req.params.remarkId);
    return done(res, "Behaviour remark removed");
  },

  trends: async (req, res) =>
    ok(res, await behaviourTrendsService.trends(req.context, req.query), "Behaviour trends retrieved successfully"),

  leaderboard: async (req, res) =>
    ok(
      res,
      await behaviourTrendsService.leaderboard(req.context, req.query),
      "Merit points leaderboard retrieved successfully"
    ),

  addNote: async (req, res) =>
    created(
      res,
      await behaviourFollowUpService.addNote(req.context, req.params.remarkId, req.body),
      "Staff note added"
    ),

  removeNote: async (req, res) => {
    await behaviourFollowUpService.removeNote(req.context, req.params.remarkId, req.params.noteId);
    return done(res, "Staff note removed");
  },

  addFollowUp: async (req, res) =>
    created(res, await behaviourFollowUpService.create(req.context, req.params.remarkId, req.body), "Follow-up added")
};
