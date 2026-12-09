import { ok } from "../../../../common/http/responses.js";
import { myWardenshipService } from "../services/myWardenship.service.js";

export const myWardenshipController = {
  get: async (req, res) => {
    const hostels = await myWardenshipService.get(req.context);
    return ok(
      res,
      hostels,
      hostels.length ? "Hostel residents retrieved successfully" : "You are not the warden of any hostel"
    );
  }
};
