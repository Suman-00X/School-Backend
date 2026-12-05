import { desc, eq } from "drizzle-orm";
import { db, transaction } from "../../../../common/database/postgres.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { buildPageMeta } from "../../../../common/utils/pagination.util.js";
import { parentService } from "../../../users/parents/index.js";
import { studentParentService, studentService } from "../../../users/students/index.js";
import { noticeService } from "../../notices/index.js";
import { privacySettingsService } from "../../settings/index.js";
import {
  CONSENT_PURPOSES,
  CONSENT_PURPOSE_LABELS,
  MESSAGE_CONSENT,
  PARENT_CHANGEABLE_PURPOSES
} from "../../shared/constants/privacy.constants.js";
import { consentRecords } from "../models/consent.schema.js";
import { consentRepository } from "../repositories/consent.repository.js";

const NOT_RECORDED = { status: "NOT_RECORDED", at: null, channel: null, givenByParentId: null, noticeVersion: null };

/* studentId -> purpose -> status. A student with no APAAR record but the old consent date
   counts as GIVEN (channel LEGACY_DATE). */
const statusMap = async (tenantId, studentIds, options) => {
  const map = new Map(studentIds.map(id => [id, {}]));
  for (const row of await consentRepository.latest(tenantId, studentIds, options))
    map.get(row.studentId)[row.purpose] = row;
  for (const { studentId, apaarConsentOn } of await consentRepository.legacyApaarDates(tenantId, studentIds, options)) {
    const purposes = map.get(studentId);
    purposes.GOV_APAAR ??= { status: "GIVEN", at: apaarConsentOn, channel: "LEGACY_DATE", givenByParentId: null };
  }
  return map;
};

const asList = purposes =>
  CONSENT_PURPOSES.map(purpose => {
    const { studentId: _s, purpose: _p, ...state } = purposes[purpose] ?? NOT_RECORDED;
    return { purpose, label: CONSENT_PURPOSE_LABELS[purpose], ...NOT_RECORDED, ...state };
  });

/* The parents linked to a student, by id */
const linkedParents = async (ctx, studentId) =>
  new Set((await studentParentService.linksForStudents(ctx, [studentId])).map(link => link.parentId));

/* Append records; GOV_APAAR keeps the old consent date in step */
const append = async (ctx, studentId, entries, { channel, dbc }) => {
  const notice = await noticeService.inForce(ctx);
  const today = await tenantToday(ctx.tenantId);
  const rows = [];
  for (const entry of entries) {
    rows.push(
      await consentRepository.create(
        ctx.tenantId,
        {
          studentId,
          purpose: entry.purpose,
          status: entry.status,
          givenByParentId: entry.givenByParentId ?? null,
          noticeId: notice?.id ?? null,
          noticeVersion: notice?.version ?? null,
          channel: entry.channel ?? channel,
          evidenceFileId: entry.evidenceFileId ?? null,
          recordedBy: ctx.userId
        },
        { dbc }
      )
    );
    if (entry.purpose === "GOV_APAAR")
      await consentRepository.setApaarDate(studentId, entry.status === "GIVEN" ? today : null, dbc ?? db);
  }
  return rows;
};

export const consentService = {
  /* One student's status per purpose and the full history (the evidence) */
  forStudent: async (ctx, studentId) => {
    if (!(await studentService.exists(ctx, studentId))) throw notFound("Student");
    const purposes = (await statusMap(ctx.tenantId, [studentId])).get(studentId);
    const history = await consentRepository.findMany(ctx.tenantId, {
      conditions: [eq(consentRecords.studentId, studentId)],
      orderBy: desc(consentRecords.createdAt)
    });
    return { studentId, purposes: asList(purposes), history };
  },

  /* The office records what a parent decided (form, paper, phone) */
  record: async (ctx, { studentId, consents, channel = "OFFICE" }) => {
    if (!(await studentService.exists(ctx, studentId))) throw notFound("Student");
    const parents = await linkedParents(ctx, studentId);
    for (const [index, entry] of consents.entries()) {
      if (entry.givenByParentId && !parents.has(entry.givenByParentId))
        throw unprocessable(`consents[${index}].givenByParentId is not a parent of this student`);
    }
    await transaction(tx => append(ctx, studentId, consents, { channel, dbc: tx }));
    return consentService.forStudent(ctx, studentId);
  },

  /* Admission (users/students): the consents on the form, by index into the admission's
     parents. With the school's requireAdmissionConsent, the core consent must be given. */
  recordAtAdmission: async (ctx, { studentId, parentIds, consents = [], source }, { dbc }) => {
    const { requireAdmissionConsent } = await privacySettingsService.options(ctx.tenantId);
    if (
      requireAdmissionConsent &&
      source !== "IMPORT" &&
      !consents.some(c => c.purpose === "CORE_EDUCATION" && c.status === "GIVEN")
    )
      throw unprocessable(
        "This school records the parents' consent at admission: add the core consent (CORE_EDUCATION, given)"
      );
    if (!consents.length) return [];
    const entries = consents.map((entry, index) => {
      if (entry.givenByParentIndex !== undefined && !parentIds[entry.givenByParentIndex])
        throw unprocessable(`consents[${index}].givenByParentIndex does not refer to a parent of this admission`);
      return {
        ...entry,
        givenByParentId: entry.givenByParentIndex === undefined ? null : parentIds[entry.givenByParentIndex]
      };
    });
    return append(ctx, studentId, entries, { channel: "ADMISSION_FORM", dbc });
  },

  /* Per student, the status of every purpose (a section, or the whole school), paginated */
  overview: async (ctx, { sectionId, page, limit }) => {
    const { rows, total } = await consentRepository.students(ctx.tenantId, { sectionId, page, limit });
    const map = await statusMap(
      ctx.tenantId,
      rows.map(r => r.id)
    );
    return {
      rows: rows.map(student => ({
        ...student,
        consents: Object.fromEntries(
          CONSENT_PURPOSES.map(purpose => [purpose, map.get(student.id)[purpose]?.status ?? "NOT_RECORDED"])
        )
      })),
      meta: buildPageMeta(page, limit, total)
    };
  },

  /* For other modules: studentId -> purpose -> status (NOT_RECORDED when none) */
  statuses: async (ctx, studentIds) => {
    const map = await statusMap(ctx.tenantId, [...new Set(studentIds)]);
    return new Map(
      [...map].map(([studentId, purposes]) => [
        studentId,
        Object.fromEntries(CONSENT_PURPOSES.map(p => [p, purposes[p]?.status ?? "NOT_RECORDED"]))
      ])
    );
  },

  /* For messaging: may a message about this student go out on this channel? Only an explicit
     refusal or withdrawal stops it (the in-app notice is always kept) */
  messageAllowed: async (ctx, studentId, channel) => {
    const purpose = MESSAGE_CONSENT[channel];
    if (!purpose || !studentId) return true;
    const status = (await statusMap(ctx.tenantId, [studentId])).get(studentId)?.[purpose]?.status;
    return status !== "REFUSED" && status !== "WITHDRAWN";
  },

  /* For WhatsApp (AUD-033): Meta requires the recipient's opt-in, so a WhatsApp message goes
     out only where a parent GAVE the consent MESSAGES_WHATSAPP: for the child the message is
     about, or else (a message to a parent or student in general) for any child of the
     recipient. */
  whatsappOptedIn: async (ctx, { studentId, userId }) => {
    let studentIds = studentId ? [studentId] : [];
    if (!studentIds.length && userId) {
      const parent = await parentService.findByUserId(ctx, userId);
      if (parent) studentIds = (await studentParentService.childrenOf(ctx, parent.id)).map(link => link.studentId);
      else {
        const student = await studentService.findByUserId(ctx, userId);
        if (student) studentIds = [student.id];
      }
    }
    if (!studentIds.length) return false;
    const map = await statusMap(ctx.tenantId, studentIds);
    return studentIds.some(id => map.get(id)?.MESSAGES_WHATSAPP?.status === "GIVEN");
  },

  /* Portal: a parent's view of a child's consents */
  forParent: async (ctx, studentId) => {
    const purposes = (await statusMap(ctx.tenantId, [studentId])).get(studentId);
    return asList(purposes).map(item => ({ ...item, changeable: PARENT_CHANGEABLE_PURPOSES.includes(item.purpose) }));
  },

  /* Portal: a parent gives or takes back a consent. given: false records WITHDRAWN when it was
     given, else REFUSED. The core consent is changed through the school. */
  changeByParent: async (ctx, studentId, purpose, { given }) => {
    if (!PARENT_CHANGEABLE_PURPOSES.includes(purpose))
      throw unprocessable(
        "Consent to the school processing your child's data is changed through the school: raise a request under Privacy and data"
      );
    const parent = await parentService.findByUserId(ctx, ctx.userId);
    if (!parent) throw notFound("Parent");
    const current = (await statusMap(ctx.tenantId, [studentId])).get(studentId)?.[purpose]?.status;
    const status = given ? "GIVEN" : current === "GIVEN" ? "WITHDRAWN" : "REFUSED";
    if (status !== current) {
      await transaction(tx =>
        append(ctx, studentId, [{ purpose, status, givenByParentId: parent.id }], { channel: "PORTAL", dbc: tx })
      );
    }
    return consentService.forParent(ctx, studentId);
  }
};
