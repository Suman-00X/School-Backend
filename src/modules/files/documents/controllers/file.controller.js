import { hasPermission } from "../../../../common/auth/grants.js";
import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { studentService } from "../../../users/students/index.js";
import { staffService } from "../../../users/staff/index.js";
import { accountService } from "../../../users/accounts/index.js";
import {
  AADHAAR_GUIDANCE,
  DOCUMENT_TYPES,
  DOWNLOAD_URL_SECONDS,
  RESTRICTED_DOCUMENT_TYPES
} from "../../shared/constants/file.constants.js";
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

const PERSON_OWNERS = ["STUDENT", "STAFF"];

/* Identity, address, birth and medical papers, and person documents from before types existed
   (they may be any of those): the office and management only (AUD-067), on top of the owner
   type's own read permission */
const RESTRICTED = {
  $or: [
    { documentType: { $in: RESTRICTED_DOCUMENT_TYPES } },
    { ownerType: { $in: PERSON_OWNERS }, category: "DOCUMENT", documentType: { $exists: false } }
  ]
};
const isRestricted = file =>
  file.documentType
    ? RESTRICTED_DOCUMENT_TYPES.includes(file.documentType)
    : PERSON_OWNERS.includes(file.ownerType) && file.category === "DOCUMENT";
const mayReadRestricted = ctx => hasPermission(ctx, can.readRestricted);

/* A file of an owner type the caller may not read, or a restricted file the caller may not
   see, is "not found", like a file of another school. Returns the file and the owner filter. */
const visible = async (ctx, fileId) => {
  const owner = await readable(ctx);
  const file = await fileService.getById(ctx, fileId, owner);
  if (isRestricted(file) && !(await mayReadRestricted(ctx))) throw notFound("File");
  return { file, owner };
};
/* What a person's file is: a photo is a PHOTOGRAPH; a document needs its type; identity
   documents and address proofs need the uploader's word that any Aadhaar in them is masked */
const documentTypeOf = ({ ownerType, category, documentType, aadhaarMasked }) => {
  if (!PERSON_OWNERS.includes(ownerType)) return documentType;
  if (category === "PHOTO") {
    if (documentType && documentType !== "PHOTOGRAPH")
      throw unprocessable("A photo is a PHOTOGRAPH; upload other papers as a DOCUMENT");
    return "PHOTOGRAPH";
  }
  if (!documentType)
    throw unprocessable(
      `Choose what the document is (documentType: ${Object.keys(DOCUMENT_TYPES)
        .filter(t => t !== "PHOTOGRAPH")
        .join(", ")})`
    );
  if (documentType === "PHOTOGRAPH") throw unprocessable("Upload a photograph as a PHOTO");
  checkAadhaar(documentType, aadhaarMasked);
  return documentType;
};
const checkAadhaar = (documentType, aadhaarMasked) => {
  if (DOCUMENT_TYPES[documentType]?.aadhaarWarning && aadhaarMasked !== true)
    throw unprocessable(
      `${AADHAAR_GUIDANCE} Confirm with aadhaarMasked: true to upload this ${DOCUMENT_TYPES[documentType].label.toLowerCase()}.`
    );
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
    const documentType = documentTypeOf(req.body);
    const { aadhaarMasked: _confirmed, ...fields } = req.body;
    const file = await fileService.store(req.context, req.file, { ...fields, ownerId, documentType });
    const [named] = await withNames(req.context, [file]);
    return created(res, named, `${file.fileName} uploaded successfully`);
  },

  list: async (req, res) => {
    const exclude = (await mayReadRestricted(req.context)) ? undefined : RESTRICTED;
    const page = await fileService.list(req.context, { ...req.query, ...(await readable(req.context)), exclude });
    return paginated(res, { ...page, rows: await withNames(req.context, page.rows) }, "Files retrieved successfully");
  },

  getById: async (req, res) => {
    const {
      file: { storageKey: _key, ...file }
    } = await visible(req.context, req.params.fileId);
    const [named] = await withNames(req.context, [file]);
    return ok(res, named, "File retrieved successfully");
  },

  /* A short-lived link; who asked for it, for which record, is kept in the audit trail */
  downloadUrl: async (req, res) => {
    const { file, owner } = await visible(req.context, req.params.fileId);
    const link = await fileService.downloadUrl(req.context, req.params.fileId, owner);
    res.locals.auditRead = {
      access: "DOWNLOAD_LINK",
      entityId: file.id ?? req.params.fileId,
      details: { ownerType: file.ownerType, ownerId: file.ownerId, category: file.category, expiresAt: link.expiresAt }
    };
    return ok(res, link, `Download link created (valid for ${minutes} minutes)`);
  },

  /* Type an older document, or change a description */
  update: async (req, res) => {
    const { file, owner } = await visible(req.context, req.params.fileId);
    const { aadhaarMasked, ...changes } = req.body;
    if (changes.documentType) {
      if (
        PERSON_OWNERS.includes(file.ownerType) &&
        (file.category === "PHOTO") !== (changes.documentType === "PHOTOGRAPH")
      )
        throw unprocessable(
          file.category === "PHOTO" ? "A photo is a PHOTOGRAPH" : "A document cannot be a PHOTOGRAPH"
        );
      checkAadhaar(changes.documentType, aadhaarMasked);
    }
    const [named] = await withNames(req.context, [await fileService.update(req.context, file.id, changes, owner)]);
    return ok(res, named, "File updated successfully");
  },

  remove: async (req, res) => {
    const { owner } = await visible(req.context, req.params.fileId);
    await fileService.remove(req.context, req.params.fileId, owner);
    return done(res, "File deleted successfully");
  }
};
