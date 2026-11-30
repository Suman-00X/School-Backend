import { decryptField } from "../../../../common/crypto/fieldEncryption.js";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { getTenant, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { StoredFile } from "../../../files/documents/models/storedFile.model.js";
import { categoryService } from "../../../helpdesk/categories/index.js";
import { ticketService } from "../../../helpdesk/tickets/index.js";
import { studentService } from "../../../users/students/index.js";
import { consentService } from "../../consents/index.js";
import { privacySettingsService } from "../../settings/index.js";
import { PRIVACY_CATEGORY, PRIVACY_REQUEST_TYPES, RECIPIENTS } from "../../shared/constants/privacy.constants.js";
import { subjectDataRepository as repo } from "../repositories/subjectData.repository.js";

/* The data-principal tools (AUD-122): what the school holds about me or my child, readable and
   downloadable, and a request to the school (correction, access, erasure, complaint). */

const EMPLOYEE_ROLES = [
  "ADMIN",
  "PRINCIPAL",
  "ACCOUNTANT",
  "STAFF",
  "TEACHER",
  "HR_MANAGER",
  "LIBRARIAN",
  "TRANSPORT_MANAGER",
  "HOSTEL_MANAGER",
  "INVENTORY_MANAGER",
  "HELPDESK_MANAGER"
];

const documentsOf = async (tenantId, ownerType, ownerId) =>
  (
    await StoredFile.find(
      { tenantId, ownerType, ownerId: String(ownerId) },
      { fileName: 1, category: 1, documentType: 1, createdAt: 1 }
    ).lean()
  ).map(f => ({ fileName: f.fileName, type: f.documentType ?? f.category, uploadedAt: f.createdAt }));

const generatedAt = async ctx => ({
  school: (await getTenant(ctx.tenantId))?.name ?? null,
  generatedAt: new Date().toISOString()
});

export const subjectDataService = {
  /* Everything about one student (the student themselves, or a parent's child: the caller has
     checked access). Staff-only behaviour records and private notes are not included. */
  forStudent: async (ctx, studentId) => {
    const stored = await repo.student(studentId);
    if (!stored) throw notFound("Student");
    const { userId, id: _id, ...student } = studentService.openSensitive(stored);
    const [account, parents, enrolments, attendance, marks, behaviour, leaveRequests, invoices, payments] =
      await Promise.all([
        repo.account(userId),
        repo.parentsOf(studentId),
        repo.enrolments(studentId),
        repo.attendance(studentId),
        repo.marks(studentId),
        repo.behaviour(studentId),
        repo.leaveRequests(studentId),
        repo.invoices(studentId),
        repo.payments(studentId)
      ]);
    return {
      ...(await generatedAt(ctx)),
      about: "student",
      account,
      profile: student,
      parents,
      enrolments,
      attendance,
      marks,
      behaviour,
      leaveRequests,
      fees: { invoices, payments },
      library: await repo.libraryLoans(userId),
      transport: await repo.transport(studentId),
      hostel: await repo.hostel(studentId),
      documents: await documentsOf(ctx.tenantId, "STUDENT", studentId),
      consents: (await consentService.forParent(ctx, studentId)).map(({ purpose, label, status, at }) => ({
        purpose,
        label,
        status,
        at
      })),
      helpdeskTickets: await repo.ticketsOf({ userId, studentId }),
      sharedWith: RECIPIENTS
    };
  },

  /* Everything about the signed-in person themselves */
  forMe: async ctx => {
    const base = { ...(await generatedAt(ctx)), about: "me", account: await repo.account(ctx.userId) };
    if (ctx.role === "STUDENT") {
      const student = await studentService.findByUserId(ctx, ctx.userId);
      return student ? { ...(await subjectDataService.forStudent(ctx, student.id)), about: "me" } : base;
    }
    const extra = {};
    if (ctx.role === "PARENT") {
      const parent = await repo.parent(ctx.userId);
      if (parent) {
        const { annualIncomeEncrypted, ...rest } = parent;
        extra.profile = {
          ...rest,
          annualIncome: annualIncomeEncrypted ? decryptField(annualIncomeEncrypted) : rest.annualIncome
        };
      }
      extra.children = "Each child's data is on the child's Privacy page";
    }
    if (EMPLOYEE_ROLES.includes(ctx.role)) {
      const employee = await repo.employee(ctx.userId);
      Object.assign(extra, {
        employment: employee,
        leave: await repo.staffLeave(ctx.userId),
        attendance: await repo.staffAttendance(ctx.userId),
        payslips: await repo.payslips(ctx.userId)
      });
    }
    return {
      ...base,
      ...extra,
      library: await repo.libraryLoans(ctx.userId),
      helpdeskTickets: await repo.ticketsOf({ userId: ctx.userId }),
      sharedWith: RECIPIENTS.slice(1)
    };
  },

  /* A request to the school, as a helpdesk ticket in "Privacy and data" with the answer date */
  request: async (ctx, { type, studentId, details }) => {
    const kind = PRIVACY_REQUEST_TYPES[type];
    if (!kind) throw unprocessable("Unknown request type");
    const category = await categoryService.ensureNamed(ctx, PRIVACY_CATEGORY);
    const { responseDays } = await privacySettingsService.contact(ctx.tenantId);
    const dueOn = addDays(await tenantToday(ctx.tenantId), responseDays);
    const ticket = await ticketService.raise(ctx, {
      categoryId: category.id,
      type: kind.ticketType,
      subject: `Privacy request: ${kind.label}`,
      description: `${details}\n\n(Privacy request: ${kind.label}. The school answers by ${dueOn}.)`,
      ...(studentId && { studentId }),
      isAnonymous: false
    });
    return { ticketId: ticket.id, ticketNumber: ticket.ticketNumber, dueOn };
  }
};
