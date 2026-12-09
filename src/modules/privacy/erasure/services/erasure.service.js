import { eq } from "drizzle-orm";
import AuditLog from "../../../../common/audit/auditLog.model.js";
import { forgetAccountState } from "../../../../common/auth/accountState.js";
import { revokeUserTokens } from "../../../../common/auth/revocation.js";
import { decryptField, encryptField } from "../../../../common/crypto/fieldEncryption.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { logger } from "../../../../common/logging/logger.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { Notification } from "../../../communication/notifications/models/index.js";
import { accountDirectory } from "../../../users/accounts/index.js";
import { privacySettingsService } from "../../settings/index.js";
import { ERASED_FIRST_NAME, ERASED_TEXT, STATUTORY_RETENTION } from "../../shared/constants/privacy.constants.js";
import { lifecycleTransaction } from "../../shared/utils/lifecycle.util.js";
import { removeFilesOf } from "../../retention/repositories/purge.repository.js";
import { privacyErasures, statutoryRecords } from "../models/erasure.schema.js";
import { erasureRepository, erasureSql, statutoryRecordRepository } from "../repositories/erasure.repository.js";
import { fullNameWithMiddle, plural } from "../../../../common/utils/format.util.js";
import { escapeRegex } from "../../../../common/utils/text.util.js";

/* Erasing a person (AUD-016a). Three different things, kept apart on purpose:
     - disable sign-in      DELETE /users/:userId (the account; data untouched)
     - leave the school     the student's enrolment is marked LEFT (records stay, read-only use)
     - erase                this: personal data removed or overwritten for good, statutory
                            records kept in a minimised, encrypted form, the erasure recorded
   PostgreSQL first, in one transaction; then files, notifications and audit entries. If a later
   step fails the erasure is PARTIAL and running it again finishes it (every step is idempotent). */

const LABEL = { STUDENT: "student", PARENT: "parent", TEACHER: "teacher", STAFF: "staff" };

const findSubject = async (ctx, subjectType, subjectId) => {
  const subject = await erasureSql.findSubject(ctx.tenantId, subjectType, subjectId);
  if (!subject)
    throw notFound(subjectType === "STAFF" ? "Staff member" : LABEL[subjectType].replace(/^./, c => c.toUpperCase()));
  return subject;
};

/* Why this person cannot be erased now (empty: they can) */
const blockersOf = async (ctx, subjectType, subject) => {
  if (subject.erasedAt) return [];
  if (subjectType === "STUDENT") return erasureSql.studentBlockers(ctx.tenantId, subject.id);
  if (subjectType === "PARENT") {
    const children = await erasureSql.livingChildren(subject.id, null);
    return children.length
      ? [
          `The parent is linked to ${plural(children.length, "student")} who ${children.length === 1 ? "is" : "are"} not erased (${children.map(c => c.code).join(", ")}). Unlink them first, or erase the students with their parents.`
        ]
      : [];
  }
  return subject.accountActive
    ? ["The account can still sign in. Deactivate it first (Users), then erase the person's data."]
    : [];
};

/* Parents of a student who would be left with no other child at the school */
const parentsToErase = async student => {
  const parents = await erasureSql.parentsOf(student.id);
  const alone = [];
  for (const parent of parents) {
    if (parent.erasedAt) continue;
    if (!(await erasureSql.livingChildren(parent.id, student.id)).length) alone.push(parent);
  }
  return alone;
};

const retainUntil = async (ctx, kind) => {
  const days = await privacySettingsService.retentionDays(ctx.tenantId, STATUTORY_RETENTION[kind]);
  return addDays(await tenantToday(ctx.tenantId), days);
};

/* The database part of one person (inside the caller's lifecycle transaction) -> { counts, files } */
const erasePerson = async (ctx, subjectType, subject, tx) => {
  const label = `${LABEL[subjectType]} ${subject.code}`;
  const counts = {};
  const files = { STUDENT: [], STAFF: [], SUBMISSION: [], HELPDESK_TICKET: [], HELPDESK_MESSAGE: [] };
  if (subjectType === "STUDENT") {
    const { counts: own, submissionIds } = await erasureSql.eraseStudentRows(subject.id, tx);
    Object.assign(counts, own);
    files.STUDENT.push(subject.id);
    files.SUBMISSION.push(...submissionIds);
  } else if (subjectType === "PARENT") {
    Object.assign(counts, await erasureSql.eraseParentRows(subject.id, subject.userId, tx));
  } else {
    Object.assign(counts, await erasureSql.eraseEmployeeRows(subjectType, subject.id, subject.userId, tx));
    files.STAFF.push(subject.id);
  }
  const tickets = await erasureSql.redactTickets(
    { userId: subject.userId, studentId: subjectType === "STUDENT" ? subject.id : null },
    tx
  );
  counts.helpdeskTickets = tickets.tickets;
  counts.helpdeskMessages = tickets.messages;
  files.HELPDESK_TICKET.push(...tickets.ticketIds);
  files.HELPDESK_MESSAGE.push(...tickets.messageIds);
  Object.assign(counts, await erasureSql.removeSignIns(subject.userId, tx));
  counts.account = await erasureSql.anonymiseUser(subject.userId, label, tx);
  return { counts, files };
};

/* Everything outside PostgreSQL for one person. -> { counts, failedSteps } */
const eraseOutside = async (ctx, subjectType, subject, { files, names }) => {
  const label = `${LABEL[subjectType]} ${subject.code}`;
  const counts = {};
  const failedSteps = [];
  const step = async (name, fn) => {
    try {
      counts[name] = await fn();
    } catch (error) {
      failedSteps.push(name);
      logger.error({ err: error, tenantId: ctx.tenantId, step: name, subjectType }, "Erasure step failed");
    }
  };
  await step("files", async () => {
    let removed = 0;
    for (const [ownerType, ids] of Object.entries(files)) removed += await removeFilesOf(ctx.tenantId, ownerType, ids);
    return removed;
  });
  const ids = [subject.id, subject.userId];
  const named = names
    .filter(name => name && name.trim().length >= 3)
    .map(name => new RegExp(escapeRegex(name.trim()), "i"));
  /* Their own inbox, notices about them (a student) or their tickets, and any notice naming them */
  await step("notifications", async () => {
    const about = [
      { userId: subject.userId },
      ...(subjectType === "STUDENT" ? [{ "data.studentId": subject.id }] : []),
      ...(files.HELPDESK_TICKET?.length ? [{ "data.ticketId": { $in: files.HELPDESK_TICKET } }] : []),
      ...named.flatMap(pattern => [{ title: pattern }, { body: pattern }, { sms: pattern }])
    ];
    return (await Notification.deleteMany({ tenantId: ctx.tenantId, $or: about })).deletedCount ?? 0;
  });
  /* Entries about the person (their records, their account) or naming them lose their summary
     and payload; entries they made keep who acted as the placeholder name; when stays */
  await step("auditEntries", async () => {
    const actor = await AuditLog.updateMany(
      { tenantId: ctx.tenantId, userId: subject.userId },
      { $set: { "actor.name": `${ERASED_FIRST_NAME} ${label}` } }
    );
    const about = await AuditLog.updateMany(
      {
        tenantId: ctx.tenantId,
        $or: [{ entityId: { $in: ids } }, ...named.map(pattern => ({ summary: pattern }))]
      },
      { $set: { summary: ERASED_TEXT, payload: {}, redactedAt: new Date() } }
    );
    return (about.modifiedCount ?? 0) + (actor.modifiedCount ?? 0);
  });
  await step("signIn", async () => {
    await revokeUserTokens(subject.userId);
    await forgetAccountState(ctx.tenantId, subject.userId);
    await accountDirectory.deactivated(ctx.tenantId, subject.userId);
    return 1;
  });
  return { counts, failedSteps };
};

const view = row => row && { ...row };

export const erasureService = {
  /* What erasing this person would do, and what stops it now */
  preview: async (ctx, { subjectType, subjectId }) => {
    const subject = await findSubject(ctx, subjectType, subjectId);
    const blockers = await blockersOf(ctx, subjectType, subject);
    const parents = subjectType === "STUDENT" && !subject.erasedAt ? await parentsToErase(subject) : [];
    return {
      subjectType,
      subjectId,
      code: subject.code,
      alreadyErased: Boolean(subject.erasedAt),
      canErase: !blockers.length,
      blockers,
      /* With includeParents: these parents have no other child at the school */
      parentsErasedWith: parents.map(p => ({ id: p.id, relation: p.relation, name: fullNameWithMiddle(p) })),
      erases: [
        "Name, contact details, date of birth, address and sign-in (the account keeps a placeholder name and cannot sign in)",
        subjectType === "STUDENT"
          ? "Blood group, category, religion, PEN, APAAR id, mother tongue and notes; behaviour records, leave requests, holistic progress cards, admit cards; remarks on attendance, marks and homework; parent links"
          : subjectType === "PARENT"
            ? "Occupation, income and notes; links to children; notes on diary signatures"
            : "Qualification, blood group and notes; bank account, PAN and IFSC; leave reasons; attendance remarks",
        "Uploaded documents and photographs, notifications, helpdesk tickets they raised (text and attachments), sessions and sign-in links",
        "Names in the audit trail (entries about the person keep who acted and when)"
      ],
      keeps:
        subjectType === "STUDENT"
          ? [
              "An admission register entry (name, date of birth, parents, admission, classes, leaving, certificates), encrypted, administrators only, until its retention date",
              "Fees, payments, refunds and the ledger (amounts, numbers and dates; no names)",
              "Issued certificates and published report cards, as issued (statutory records)",
              "Attendance marks, marks and enrolments, under the placeholder name"
            ]
          : subjectType === "PARENT"
            ? ["Payments the parent made (amounts; no names)", "Consent records they gave, as evidence (ids only)"]
            : [
                "A service record (name, code, role, joining, payslip numbers), encrypted, administrators only, until its retention date",
                "Payslips and payroll runs as issued (masked bank and PAN)"
              ]
    };
  },

  erase: async (ctx, { subjectType, subjectId, reason, reference, includeParents = false }) => {
    const subject = await findSubject(ctx, subjectType, subjectId);
    if (subject.userId === ctx.userId) throw unprocessable("You cannot erase your own data");

    /* Already erased: finish what a failed run left (files, MongoDB), never erase twice */
    if (subject.erasedAt) {
      const previous = await erasureRepository.findOne(ctx.tenantId, [
        eq(privacyErasures.subjectId, subject.id),
        eq(privacyErasures.subjectType, subjectType)
      ]);
      if (!previous) throw conflict("This person's data was already erased");
      if (previous.status === "COMPLETED") return view(previous);
      const outside = await eraseOutside(ctx, subjectType, subject, {
        files: {
          STUDENT: subjectType === "STUDENT" ? [subject.id] : [],
          STAFF: ["TEACHER", "STAFF"].includes(subjectType) ? [subject.id] : []
        },
        names: []
      });
      return view(
        await erasureRepository.update(ctx.tenantId, previous.id, {
          status: outside.failedSteps.length ? "PARTIAL" : "COMPLETED",
          counts: { ...previous.counts, ...outside.counts },
          failedSteps: outside.failedSteps,
          completedAt: outside.failedSteps.length ? null : new Date()
        })
      );
    }

    const blockers = await blockersOf(ctx, subjectType, subject);
    if (blockers.length) throw unprocessable(blockers.join(" "));
    const parents = subjectType === "STUDENT" && includeParents ? await parentsToErase(subject) : [];

    /* PostgreSQL: the statutory record, then every row, in one transaction */
    const done = await lifecycleTransaction(async tx => {
      let statutory = null;
      const names = [];
      if (subjectType === "STUDENT" || subjectType === "TEACHER" || subjectType === "STAFF") {
        const kind = subjectType === "STUDENT" ? "ADMISSION_REGISTER" : "EMPLOYMENT_RECORD";
        const content =
          subjectType === "STUDENT"
            ? await erasureSql.admissionRegisterOf(subject.id, tx)
            : await erasureSql.employmentRecordOf(subjectType, subject.id, tx);
        names.push(fullNameWithMiddle(content.student ?? content.person));
        statutory = await statutoryRecordRepository.create(
          ctx.tenantId,
          {
            kind,
            subjectType,
            subjectId: subject.id,
            subjectCode: subject.code,
            payload: encryptField(JSON.stringify(content)),
            retainUntil: await retainUntil(ctx, kind),
            createdBy: ctx.userId
          },
          { dbc: tx }
        );
      } else {
        names.push(fullNameWithMiddle(await erasureSql.nameOf(subject.userId, tx)));
      }
      const own = await erasePerson(ctx, subjectType, subject, tx);
      const erasure = await erasureRepository.create(
        ctx.tenantId,
        {
          subjectType,
          subjectId: subject.id,
          subjectUserId: subject.userId,
          subjectCode: subject.code,
          reason,
          reference: reference ?? null,
          status: "PARTIAL",
          counts: own.counts,
          statutoryRecordId: statutory?.id ?? null,
          performedBy: ctx.userId
        },
        { dbc: tx }
      );

      const withParents = [];
      for (const parent of parents) {
        const parentSubject = await erasureSql.findSubject(ctx.tenantId, "PARENT", parent.id, tx);
        const parentOwn = await erasePerson(ctx, "PARENT", parentSubject, tx);
        const parentErasure = await erasureRepository.create(
          ctx.tenantId,
          {
            subjectType: "PARENT",
            subjectId: parentSubject.id,
            subjectUserId: parentSubject.userId,
            subjectCode: parentSubject.code,
            reason,
            reference: reference ?? null,
            status: "PARTIAL",
            counts: parentOwn.counts,
            viaErasureId: erasure.id,
            performedBy: ctx.userId
          },
          { dbc: tx }
        );
        withParents.push({
          subject: parentSubject,
          own: parentOwn,
          erasure: parentErasure,
          name: fullNameWithMiddle(parent)
        });
      }
      return { erasure, own, names, withParents };
    });

    /* Outside PostgreSQL: files, notifications, audit entries, sign-in */
    const finish = async (erasure, type, person, own, names) => {
      const outside = await eraseOutside(ctx, type, person, { files: own.files, names });
      return erasureRepository.update(ctx.tenantId, erasure.id, {
        status: outside.failedSteps.length ? "PARTIAL" : "COMPLETED",
        counts: { ...own.counts, ...outside.counts },
        failedSteps: outside.failedSteps,
        completedAt: outside.failedSteps.length ? null : new Date()
      });
    };
    for (const parent of done.withParents)
      await finish(parent.erasure, "PARENT", parent.subject, parent.own, [parent.name]);
    const result = await finish(done.erasure, subjectType, subject, done.own, done.names);
    return { ...view(result), parentsErased: done.withParents.map(p => p.erasure.id) };
  },

  list: (ctx, { page, limit, subjectType }) =>
    erasureRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [subjectType && eq(privacyErasures.subjectType, subjectType)].filter(Boolean)
    }),

  /* Statutory records: decrypted for the administrator */
  listStatutory: async (ctx, { page, limit, kind, subjectCode }) => {
    const result = await statutoryRecordRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [
        kind && eq(statutoryRecords.kind, kind),
        subjectCode && eq(statutoryRecords.subjectCode, subjectCode)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(({ payload: _payload, ...row }) => row) };
  },

  getStatutory: async (ctx, recordId) => {
    const record = await statutoryRecordRepository.findOne(ctx.tenantId, [eq(statutoryRecords.id, recordId)]);
    if (!record) throw notFound("Statutory record");
    return { ...record, payload: JSON.parse(decryptField(record.payload)) };
  },

  /* Retention (privacy/retention): statutory records of a kind past their date */
  purgeStatutory: async (tenantId, kind) => erasureSql.purgeStatutory(tenantId, kind, await tenantToday(tenantId))
};
