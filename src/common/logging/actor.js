/* Who sent a request, as the access and request logs write it. A handler or route sets
   res.locals.hideActor for a request that must not be traced to its sender (an anonymous
   helpdesk raiser, AUD-141): the line then leaves out the user id, role, IP and browser. */
export const actorFields = (req, res) =>
  res?.locals?.hideActor
    ? { userId: null, role: null, ip: null, userAgent: null, actorHidden: true }
    : {
        userId: req.context?.userId ?? null,
        role: req.context?.role ?? null,
        ip: req.ip ?? null,
        userAgent: req.get?.("user-agent") ?? null
      };
