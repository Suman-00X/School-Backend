import { created, ok, paginated } from "../../../../common/http/responses.js";
import { expiredText } from "../../shared/utils/documents.util.js";
import { routeLabel } from "../../shared/utils/format.util.js";
import { assignmentService } from "../services/assignment.service.js";
import { fullName } from "../../../../common/utils/format.util.js";
import { hhmm } from "../../../../common/utils/date.util.js";

/* "Asha Rao: Route R1, stop Market Road (pickup 07:30)" */
const describe = assignment => {
  const pickup = hhmm(assignment.stop.pickupTime);
  return `${fullName(assignment.student.user)}: ${routeLabel(assignment.route)}, stop ${assignment.stop.name}${pickup ? ` (pickup ${pickup})` : ""}`;
};

/* ". Note: the vehicle's permit expired on 2026-12-01; renew it" when a document ran out */
const vehicleNote = assignment =>
  assignment.vehicleExpiredDocuments?.length
    ? `. Note: the vehicle's ${expiredText(assignment.vehicleExpiredDocuments)}; renew it`
    : "";

export const assignmentController = {
  create: async (req, res) => {
    const assignment = await assignmentService.create(req.context, req.body);
    return created(res, assignment, `Transport assigned. ${describe(assignment)}${vehicleNote(assignment)}`);
  },

  list: async (req, res) =>
    paginated(
      res,
      await assignmentService.list(req.context, req.query),
      "Transport assignments retrieved successfully"
    ),

  getById: async (req, res) =>
    ok(
      res,
      await assignmentService.getById(req.context, req.params.assignmentId),
      "Transport assignment retrieved successfully"
    ),

  end: async (req, res) => {
    const assignment = await assignmentService.end(req.context, req.params.assignmentId, req.body);
    return ok(
      res,
      assignment,
      `Transport ended for ${fullName(assignment.student.user)}. Last day ${assignment.endDate}`
    );
  },

  change: async (req, res) => {
    const assignment = await assignmentService.change(req.context, req.params.assignmentId, req.body);
    return created(
      res,
      assignment,
      `Transport changed from ${assignment.startDate}. ${describe(assignment)}${vehicleNote(assignment)}`
    );
  }
};
