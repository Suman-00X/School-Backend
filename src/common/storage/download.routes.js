import { Router } from "express";
import { notFound, schoolSuspended } from "../http/errors.js";
import { tenantRecord } from "../tenancy/context.js";
import { readDownloadToken } from "./signedToken.js";
import { storage } from "./storage.js";
import { dispositionFor, schoolOfKey } from "./disposition.js";

/* GET /files/signed/:token, for local-disk storage. The token itself is the
   authorization (HMAC-signed, short-lived), like an S3 presigned URL.
   A school's files (keys "<tenantId>/…") stop downloading as soon as the school is
   suspended or deleted, not when the link expires (AUD-168). Files are downloaded, never
   shown on the API's origin, except PDFs and plain images without a file name (the
   school logo); the type stored at upload is not trusted further (AUD-130). */
const router = Router();

router.get("/signed/:token", async (req, res) => {
  req.routePattern = "/files/signed/:token";
  const grant = readDownloadToken(req.params.token);
  if (!grant) throw notFound("File");

  const schoolId = schoolOfKey(grant.key);
  if (schoolId) {
    const school = await tenantRecord(schoolId);
    if (!school) throw notFound("File");
    if (school.status !== "ACTIVE") throw schoolSuspended();
  }

  let stream;
  try {
    stream = await storage.getStream(grant.key);
  } catch {
    throw notFound("File");
  }

  const { contentType, disposition } = dispositionFor(grant);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", disposition);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=0, no-store");
  stream.pipe(res);
});

export default router;
