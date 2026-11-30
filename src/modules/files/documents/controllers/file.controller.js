import { hasPermission } from "../../../../common/auth/grants.js";
import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { unprocessable } from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { staffService } from "../../../users/staff/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { DOWNLOAD_URL_SECONDS } from "../../shared/constants/file.constants.js";
import { FILE_PERMISSIONS as can } from "../permissions/file.permissions.js";
import { fileService } from "../services/file.service.js";

/* The owner types this caller may list, open, download and delete here (AR-C2A-2);
   anything else is "not found" */
const readable = async ctx => {
  const [general, student, staff] = await Promise.all([
    hasPermission(ctx, can.read),
    hasPermission(ctx, can.readStudent),
    hasPermission(ctx, can.readStaff)
  ]);
  return {
    ownerTypes: [student && "STUDENT", staff && "STAFF", general && "GENERAL"].filter(Boolean)
  };
};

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

const fullName = user => (user ? `${user.firstName} ${user.lastName}`.trim() : null);

/* Rows keep the uploader's user id and the owner's record id; add the uploader's name (people
   who have left included) and the owner's name (a student's or staff member's name, which a
   caller who may see the file may see too: HR need not be able to list staff to know whose
   document it is) */
const withNames = async (ctx, files) => {
  const ids = type => [...new Set(files.filter(f => f.ownerType === type).map(f => f.ownerId))];
  const [students, staff] = await Promise.all([
    studentService.findManyByIds(ctx, ids("STUDENT")),
    staffService.findManyByIds(ctx, ids("STAFF"))
  ]);
  const accounts = await accountService.findAnyByIds(ctx, [
    ...new Set([...files.map(f => f.uploadedBy), ...staff.map(s => s.userId)].filter(Boolean))
  ]);
  const accountName = new Map(accounts.map(a => [a.id, fullName(a)]));
  const owners = new Map([
    ...students.map(s => [`STUDENT:${s.id}`, `${fullName(s.user)} · ${s.admissionNumber}`]),
    ...staff.map(s => [`STAFF:${s.id}`, accountName.get(s.userId) ?? null])
  ]);
  return files.map(f => ({
    ...f,
    ownerName: f.ownerType === "GENERAL" ? null : (owners.get(`${f.ownerType}:${f.ownerId}`) ?? null),
    uploadedByName: accountName.get(f.uploadedBy) ?? null
  }));
};

const minutes = Math.round(DOWNLOAD_URL_SECONDS / 60);

export const fileController = {
  upload: async (req, res) => {
    const ownerId = await checkOwner(req.context, req.body);
    const file = await fileService.store(req.context, req.file, { ...req.body, ownerId });
    const [named] = await withNames(req.context, [file]);
    return created(res, named, `${file.fileName} uploaded successfully`);
  },

  list: async (req, res) => {
    const page = await fileService.list(req.context, { ...req.query, ...(await readable(req.context)) });
    return paginated(res, { ...page, rows: await withNames(req.context, page.rows) }, "Files retrieved successfully");
  },

  getById: async (req, res) => {
    const { storageKey: _key, ...file } = await fileService.getById(
      req.context,
      req.params.fileId,
      await readable(req.context)
    );
    const [named] = await withNames(req.context, [file]);
    return ok(res, named, "File retrieved successfully");
  },

  /* A short-lived link; who asked for it, for which record, is kept in the audit trail */
  downloadUrl: async (req, res) => {
    const owner = await readable(req.context);
    const file = await fileService.getById(req.context, req.params.fileId, owner);
    const link = await fileService.downloadUrl(req.context, req.params.fileId, owner);
    res.locals.auditRead = {
      access: "DOWNLOAD_LINK",
      entityId: file.id ?? req.params.fileId,
      details: { ownerType: file.ownerType, ownerId: file.ownerId, category: file.category, expiresAt: link.expiresAt }
    };
    return ok(res, link, `Download link created (valid for ${minutes} minutes)`);
  },

  remove: async (req, res) => {
    await fileService.remove(req.context, req.params.fileId, await readable(req.context));
    return done(res, "File deleted successfully");
  }
};
