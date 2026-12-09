import { validationError, unauthorized } from "../../../../common/http/errors.js";
import { created, done, ok } from "../../../../common/http/responses.js";
import {
  clearRefreshCookie,
  deliverSession,
  presentedRefreshToken,
  wantsCookie
} from "../../shared/utils/refreshCookie.util.js";
import { clientInfo } from "../../shared/utils/request.util.js";
import { sessionService } from "../services/session.service.js";

const SESSION_ENDED = "Your session has ended. Please sign in again.";

export const sessionController = {
  /* 201 with a session, or 200 with the schools to choose from (no session yet) */
  login: async (req, res) => {
    const result = await sessionService.login(req.body, clientInfo(req));
    if (result.chooseSchool) return ok(res, result, "Choose a school to continue");
    return created(
      res,
      deliverSession(req, res, result),
      `Signed in as ${result.user.firstName} ${result.user.lastName}`
    );
  },

  /* The refresh token from the body (API clients) or the web app's cookie */
  refresh: async (req, res) => {
    const refreshToken = presentedRefreshToken(req);
    if (!refreshToken) {
      if (wantsCookie(req)) throw unauthorized(SESSION_ENDED);
      throw validationError("Invalid request: refreshToken is required", [
        { field: "refreshToken", message: "is required" }
      ]);
    }
    try {
      const session = await sessionService.refresh(refreshToken, clientInfo(req));
      return ok(res, deliverSession(req, res, session), "Session refreshed");
    } catch (error) {
      /* A cookie that no longer works is dropped, so the browser stops sending it */
      if (error.status === 401 && wantsCookie(req)) clearRefreshCookie(res);
      throw error;
    }
  },

  /* Sign out with the web app's cookie: the session it names ends, and the cookie is cleared */
  logoutByCookie: async (req, res) => {
    const refreshToken = presentedRefreshToken(req);
    if (refreshToken) await sessionService.logoutByRefreshToken(refreshToken);
    clearRefreshCookie(res);
    return done(res, "Signed out");
  },

  logout: async (req, res) => {
    await sessionService.logout(req.context);
    clearRefreshCookie(res);
    return done(res, "Signed out");
  },

  list: async (req, res) => ok(res, await sessionService.list(req.context), "Your signed-in devices"),

  revoke: async (req, res) => {
    await sessionService.revoke(req.context, req.params.sessionId);
    return done(res, "That device has been signed out");
  }
};
