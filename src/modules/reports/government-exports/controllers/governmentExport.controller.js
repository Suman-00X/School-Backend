import { hasPermission } from "../../../../common/auth/grants.js";
import { sendTable } from "../../../../common/export/exporters.js";
import { forbidden } from "../../../../common/http/errors.js";
import { ok } from "../../../../common/http/responses.js";
import { STUDENT_PERMISSIONS } from "../../../users/students/index.js";
import { governmentExportService } from "../services/governmentExport.service.js";

/* Every column of these files is a student's sensitive data (category, religion, PEN, APAAR,
   date of birth): the caller must also be allowed to read it (AR-C2A-1), so a role policy that
   takes users.students.readSensitive from a role takes these files too */
const assertSensitiveReader = async ctx => {
  if (!(await hasPermission(ctx, STUDENT_PERMISSIONS.readSensitive))) {
    throw forbidden("These files carry students' sensitive details, which your role may not read");
  }
};

const download = build => async (req, res) => {
  await assertSensitiveReader(req.context);
  return sendTable(res, { ...(await build(req)), format: req.query.format });
};

export const governmentExportController = {
  readiness: async (req, res) => {
    await assertSensitiveReader(req.context);
    const readiness = await governmentExportService.readiness(req.context, req.query);
    return ok(
      res,
      readiness,
      `${readiness.ready.udise} of ${readiness.students} students are ready for UDISE+, ${readiness.ready.apaar} for APAAR`
    );
  },
  udise: download(req => governmentExportService.udise(req.context, req.query)),
  apaar: download(req => governmentExportService.apaar(req.context, req.query))
};
