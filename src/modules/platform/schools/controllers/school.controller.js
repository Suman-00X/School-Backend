import { created, ok, paginated } from "../../../../common/http/responses.js";
import { clientOf } from "../../shared/utils/client.util.js";
import { schoolService } from "../services/school.service.js";

/* Where an invitation went, for the message (never the link itself) */
const sentMessage = ({ sent, sentTo }) => {
  if (!sent)
    return "The invitation could not be delivered. Check the administrator's email and phone, then send it again.";
  const where = [sentTo.email && "email", sentTo.sms && "SMS"].filter(Boolean).join(" and ");
  return `A link to set a password has been sent to the administrator by ${where}`;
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

  setStatus: async (req, res) => {
    const school = await schoolService.setStatus(req.systemAdmin, req.params.schoolId, req.body, clientOf(req));
    return ok(res, school, school.status === "ACTIVE" ? `${school.name} is active` : `${school.name} is suspended`);
  },

  inviteAdmin: async (req, res) => {
    const invitation = await schoolService.inviteAdmin(
      req.systemAdmin,
      req.params.schoolId,
      req.params.userId,
      clientOf(req)
    );
    return created(res, invitation, sentMessage(invitation));
  }
};
