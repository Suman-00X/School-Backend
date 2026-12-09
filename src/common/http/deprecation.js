/* Marks a route as deprecated (docs/API_CHANGELOG.md, "Deprecation policy"):

     router.get("/old-report", deprecated({ since: "2027-01-15", sunset: "2027-07-15",
       replacement: "/api/v1/reports/new-report" }), …)

   Every answer then carries Deprecation (RFC 9745: the date it was deprecated), Sunset
   (RFC 8594: the date it may stop working) and a Link to its replacement, and the OpenAPI
   document lists the operation as deprecated. Dates are calendar days, read as 00:00 UTC. */

const atMidnightUtc = (day, what) => {
  const time = Date.parse(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? "") || Number.isNaN(time)) {
    throw new Error(`deprecated(): ${what} must be a date like 2027-01-15 (got "${day}")`);
  }
  return time;
};

export const deprecated = ({ since, sunset, replacement } = {}) => {
  const sinceAt = atMidnightUtc(since, "since");
  const sunsetAt = sunset ? atMidnightUtc(sunset, "sunset") : null;
  if (sunsetAt !== null && sunsetAt <= sinceAt) throw new Error("deprecated(): sunset must come after since");

  const handler = (req, res, next) => {
    res.setHeader("Deprecation", `@${Math.floor(sinceAt / 1000)}`);
    if (sunsetAt !== null) res.setHeader("Sunset", new Date(sunsetAt).toUTCString());
    if (replacement) res.append("Link", `<${replacement}>; rel="successor-version"`);
    next();
  };
  handler.__openapi = {
    deprecated: true,
    description:
      `Deprecated since ${since}` +
      (sunset ? `; may stop working after ${sunset}` : "") +
      (replacement ? `. Use \`${replacement}\` instead.` : ".")
  };
  return handler;
};
