import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { staffService } from "../../../users/staff/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { DIRECT_OWNER_TYPES } from "../../shared/constants/file.constants.js";
import { fileService } from "../services/file.service.js";

const direct = { ownerTypes: DIRECT_OWNER_TYPES };

/* The owner named in an upload must exist in this school */
const checkOwner = async (ctx, { ownerType, ownerId }) => {
  if (ownerType === "GENERAL") return ctx.tenantId;
  if (!ownerId) throw unprocessable("ownerId is required for student and staff files");
  const exists =
    ownerType === "STUDENT"
      ? await studentService.exists(ctx, ownerId)
      : (await staffService.findManyByIds(ctx, [ownerId])).length > 0;
  if (!exists) throw unprocessable(`ownerId does not refer to an existing ${ownerType.toLowerCase()} record`);
  return ownerId;
};

/* Rows keep the uploader's user id; add their name (people who have left included) */
const withUploaderNames = async (ctx, files) => {
  const accounts = await accountService.findAnyByIds(ctx, [...new Set(files.map(f => f.uploadedBy).filter(Boolean))]);
  const names = new Map(accounts.map(a => [a.id, `${a.firstName} ${a.lastName}`.trim()]));
  return files.map(f => ({ ...f, uploadedByName: names.get(f.uploadedBy) ?? null }));
};

export const fileController = {
  upload: async (req, res) => {
    const ownerId = await checkOwner(req.context, req.body);
    const file = await fileService.store(req.context, req.file, { ...req.body, ownerId });
    const [named] = await withUploaderNames(req.context, [file]);
    return created(res, named, `${file.fileName} uploaded successfully`);
  },

  list: async (req, res) => {
    const page = await fileService.list(req.context, { ...req.query, ...direct });
    return paginated(
      res,
      { ...page, rows: await withUploaderNames(req.context, page.rows) },
      "Files retrieved successfully"
    );
  },

  getById: async (req, res) => {
    const { storageKey: _key, ...file } = await fileService.getById(req.context, req.params.fileId, direct);
    const [named] = await withUploaderNames(req.context, [file]);
    return ok(res, named, "File retrieved successfully");
  },

  downloadUrl: async (req, res) =>
    ok(
      res,
      await fileService.downloadUrl(req.context, req.params.fileId, direct),
      "Download link created (valid for 15 minutes)"
    ),

  remove: async (req, res) => {
    await fileService.remove(req.context, req.params.fileId, direct);
    return done(res, "File deleted successfully");
  }
};
