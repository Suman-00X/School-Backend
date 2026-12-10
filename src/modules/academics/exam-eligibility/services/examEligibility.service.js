import { eq } from "drizzle-orm";
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { toMinor } from "../../../../common/money/money.js";
import { schoolFormat, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { schoolFormatter } from "../../../../common/utils/format.util.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { overdueByStudent } from "../../../finance/shared/index.js";
import { academicYearService } from "../../academic-years/index.js";
import { attendanceService, exactPercentageOf } from "../../attendance/index.js";
import { enrollmentService } from "../../enrollments/index.js";
import { examPaperService, examService } from "../../exams/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { examEligibilityExemptions } from "../models/examEligibility.schema.js";
import {
  examEligibilityExemptionRepository,
  examEligibilityPolicyRepository
} from "../repositories/examEligibility.repository.js";
import { sectionLabel } from "../../shared/utils/section.util.js";

const POLICY_FIELDS = ["attendanceRuleEnabled", "minAttendancePercentage", "duesRuleEnabled", "maxOverdueAmount"];

const policyView = policy => ({
  id: policy.id,
  ...Object.fromEntries(POLICY_FIELDS.map(field => [field, policy[field]])),
  updatedAt: policy.updatedAt
});

const minDate = (a, b) => (a <= b ? a : b);

const INDIA = schoolFormatter();

/* The dates an exam is judged on. Attendance counts from the start of the year up to the
   day before the exam starts (or today, if earlier), so it stops changing once the exam
   begins. Dues are what is overdue today: fees paid since count straight away. */
export const judgedOn = (exam, today) => ({
  attendanceThrough: exam.startDate ? minDate(today, addDays(exam.startDate, -1)) : today,
  duesAsOf: today
});

/* The percentage in a refusal: the one-decimal figure, unless it rounds up to the
   requirement (74.95% shows as 75%), then two decimals rounded down so it reads as below */
const shortfallText = (percentage, exact, required) =>
  percentage < required ? percentage : Math.floor(exact * 100 + 1e-9) / 100;

/* One student against the policy. attendance: the summary's percentage, over the marked days
   only (D-30; null when no day was marked yet, which never blocks), shown rounded to one decimal but compared
   unrounded (exactPercentage, AR-INT3-1: 74.95% is below 75%); overdue: amount owed past due.
   format: the school's formatter, for amounts in the reasons (D-90; India's when not given) */
export const judge = (policy, { percentage, exactPercentage = percentage, overdue, exemption }, format = INDIA) => {
  const attendanceMet =
    !policy.attendanceRuleEnabled || exactPercentage === null || exactPercentage >= policy.minAttendancePercentage;
  const duesMet = !policy.duesRuleEnabled || toMinor(overdue) <= toMinor(policy.maxOverdueAmount);
  const reasons = [
    !attendanceMet &&
      `Attendance ${shortfallText(percentage, exactPercentage, policy.minAttendancePercentage)}% is below the required ${policy.minAttendancePercentage}%`,
    !duesMet &&
      `Overdue fees of ${format.money(overdue)} are above the allowed ${format.money(policy.maxOverdueAmount)}`
  ].filter(Boolean);
  return {
    attendance: {
      percentage,
      required: policy.attendanceRuleEnabled ? policy.minAttendancePercentage : null,
      met: attendanceMet
    },
    dues: { overdue, allowed: policy.duesRuleEnabled ? policy.maxOverdueAmount : null, met: duesMet },
    meetsRules: attendanceMet && duesMet,
    exemption: exemption
      ? { reason: exemption.reason, grantedBy: exemption.grantedBy, grantedAt: exemption.createdAt }
      : null,
    eligible: (attendanceMet && duesMet) || Boolean(exemption),
    reasons
  };
};

export const examEligibilityPolicyService = {
  get: async ctx => policyView(await examEligibilityPolicyRepository.ensure(ctx.tenantId)),

  update: async (ctx, changes) => {
    const policy = await examEligibilityPolicyRepository.ensure(ctx.tenantId);
    await examEligibilityPolicyRepository.update(ctx.tenantId, policy.id, changes);
    return examEligibilityPolicyService.get(ctx);
  }
};

export const examEligibilityService = {
  /* Every student of the sections sitting the exam (or of one section), judged against the
     school's rules today: their attendance, overdue fees, any exemption, and the verdict */
  evaluate: async (ctx, examId, { sectionId } = {}) => {
    const exam = await examService.getById(ctx, examId);
    const papers = await examPaperService.findForExam(ctx, examId, { sectionId });
    const sectionIds = [...new Set(papers.map(paper => paper.sectionId))];
    if (sectionId && !sectionIds.length) throw unprocessable("This section has no papers in the exam");

    const [policy, today, sections, exemptions] = await Promise.all([
      examEligibilityPolicyRepository.ensure(ctx.tenantId),
      tenantToday(ctx.tenantId),
      sectionService.findAllInYear(ctx, exam.academicYearId),
      examEligibilityExemptionRepository.findMany(ctx.tenantId, {
        conditions: [eq(examEligibilityExemptions.examId, examId)]
      })
    ]);
    const dates = judgedOn(exam, today);
    const exemptionOf = new Map(exemptions.map(exemption => [exemption.studentId, exemption]));
    const sectionOf = new Map(sections.map(section => [section.id, section]));
    const ordered = sectionIds
      .map(id => sectionOf.get(id))
      .filter(Boolean)
      .sort(
        (a, b) => (a.class?.classOrder ?? 0) - (b.class?.classOrder ?? 0) || a.sectionName.localeCompare(b.sectionName)
      );

    /* Every section's roster and attendance at once: a fixed number of queries however many
       sections sit the exam (AUD-020). A teacher sees only the sections they teach. */
    for (const section of ordered) await teachingScope.assertSection(ctx, section.id);
    const academicYear = await academicYearService.findById(ctx, exam.academicYearId);
    const { sections: attendance } = await attendanceService.sectionsTotals(ctx, {
      academicYear,
      sectionIds: ordered.map(section => section.id),
      to: dates.attendanceThrough
    });
    const perSection = ordered.map(section => ({ section, students: attendance.get(section.id) ?? [] }));
    const overdueOf = await overdueByStudent(
      ctx,
      perSection.flatMap(({ students }) => students.map(student => student.studentId)),
      { asOf: dates.duesAsOf }
    );

    const format = await schoolFormat(ctx.tenantId);
    const result = perSection.map(({ section, students }) => ({
      section: { id: section.id, name: sectionLabel(section) },
      students: students.map(student => ({
        studentId: student.studentId,
        enrollmentId: student.enrollmentId,
        rollNumber: student.rollNumber,
        admissionNumber: student.admissionNumber,
        firstName: student.firstName,
        lastName: student.lastName,
        ...judge(
          policy,
          {
            percentage: student.percentage,
            exactPercentage: exactPercentageOf(student),
            overdue: overdueOf.get(student.studentId) ?? 0,
            exemption: exemptionOf.get(student.studentId)
          },
          format
        )
      }))
    }));
    const students = result.flatMap(s => s.students);

    return {
      exam: {
        id: exam.id,
        examName: exam.examName,
        startDate: exam.startDate,
        endDate: exam.endDate,
        academicYearId: exam.academicYearId
      },
      policy: policyView(policy),
      ...dates,
      totals: {
        students: students.length,
        eligible: students.filter(s => s.eligible).length,
        notEligible: students.filter(s => !s.eligible).length,
        exempted: students.filter(s => s.exemption && !s.meetsRules).length
      },
      sections: result
    };
  },

  /* Allow a student to sit the exam whatever the rules say */
  exempt: async (ctx, examId, { studentId, reason }) => {
    const exam = await examService.getById(ctx, examId);
    /* Exemptions have no year of their own for the archive triggers to see */
    await academicYearService.assertWritable(ctx, exam.academicYearId);
    const enrollment = await enrollmentService.findForStudent(ctx, studentId, exam.academicYearId);
    if (!enrollment) throw unprocessable("The student is not enrolled in the exam's academic year");
    return examEligibilityExemptionRepository.create(ctx.tenantId, {
      examId,
      studentId,
      reason,
      grantedBy: ctx.userId ?? null
    });
  },

  /* The rules apply to the student again (an admit card already issued stays until cards are generated again) */
  removeExemption: async (ctx, examId, studentId) => {
    await academicYearService.assertWritable(ctx, (await examService.getById(ctx, examId)).academicYearId);
    const exemption = await examEligibilityExemptionRepository.findOne(ctx.tenantId, [
      eq(examEligibilityExemptions.examId, examId),
      eq(examEligibilityExemptions.studentId, studentId)
    ]);
    if (!exemption) throw notFound("Exemption");
    return examEligibilityExemptionRepository.softDelete(ctx.tenantId, exemption.id);
  },

  /* The exam is being removed: its exemptions go with it */
  releaseExam: (ctx, examId, { dbc }) =>
    examEligibilityExemptionRepository.softDeleteWhere(ctx.tenantId, [eq(examEligibilityExemptions.examId, examId)], {
      dbc
    })
};
