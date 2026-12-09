import { created, ok, paginated } from "../../../../common/http/responses.js";
import { clientOf } from "../../shared/utils/client.util.js";
import { schoolService } from "../services/school.service.js";

/* Where an invitation went, for the message (never the link itself) */
const sentMessage = ({ sent, sentTo, emailProblem }) => {
  if (!sent && emailProblem === "NOT_SET_UP")
    return "The invitation could not be sent: email is not set up on the platform yet. Send a new link once it is";
  if (!sent) return "The invitation could not be delivered. Check the administrator's email, then send it again";
  return `A link to set a password has been emailed to the administrator${sentTo.sms ? ", with an SMS telling them so" : ""}`;
};

export const schoolController = {
  list: async (req, res) => paginated(res, await schoolService.list(req.query), "Schools retrieved successfully"),

  codeAvailability: async (req, res) => {
    const result = await schoolService.codeAvailable(req.query.code);
    return ok(res, result, result.available ? `${result.code} is available` : `${result.code} is already taken`);
  },

  get: async (req, res) => ok(res, await schoolService.get(req.params.schoolId), "School retrieved successfully"),

  onboard: async (req, res) => {
    const result = await schoolService.onboard(req.systemAdmin, req.body, clientOf(req));
    return created(res, result, `${result.school.name} is ready. ${sentMessage(result.invitation)}.`);
  },

  update: async (req, res) =>
    ok(
      res,
      await schoolService.update(req.systemAdmin, req.params.schoolId, req.body, clientOf(req)),
      "Number of students updated"
    ),

  setModules: async (req, res) =>
    ok(
      res,
      await schoolService.setModules(req.systemAdmin, req.params.schoolId, req.body, clientOf(req)),
      "Modules updated"
    ),

  inviteAdmin: async (req, res) => {
    const invitation = await schoolService.inviteAdmin(
      req.systemAdmin,
      req.params.schoolId,
      req.params.userId,
      clientOf(req)
    );
    return created(res, invitation, `${sentMessage(invitation)}.`);
  }
};
