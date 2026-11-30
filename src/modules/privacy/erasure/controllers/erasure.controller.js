import { created, ok, paginated } from "../../../../common/http/responses.js";
import { erasureService } from "../services/erasure.service.js";

export const erasureController = {
  preview: async (req, res) => ok(res, await erasureService.preview(req.context, req.query), "Erasure preview"),

  erase: async (req, res) => {
    const erasure = await erasureService.erase(req.context, req.body);
    res.locals.entityId = erasure.id;
    /* The summary names no one: the audit trail must not re-store what was erased */
    return created(
      res,
      erasure,
      erasure.status === "COMPLETED"
        ? `${erasure.subjectType.toLowerCase()} ${erasure.subjectCode} erased`
        : `${erasure.subjectType.toLowerCase()} ${erasure.subjectCode} erased in the database; ${erasure.failedSteps.join(", ")} failed: run the erasure again to finish`
    );
  },

  list: async (req, res) =>
    paginated(res, await erasureService.list(req.context, req.query), "Erasures retrieved successfully"),

  listStatutory: async (req, res) =>
    paginated(
      res,
      await erasureService.listStatutory(req.context, req.query),
      "Statutory records retrieved successfully"
    ),

  getStatutory: async (req, res) =>
    ok(
      res,
      await erasureService.getStatutory(req.context, req.params.recordId),
      "Statutory record retrieved successfully"
    )
};
