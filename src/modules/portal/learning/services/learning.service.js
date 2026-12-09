import { notFound } from "../../../../common/http/errors.js";
import { teacherService } from "../../../users/teachers/index.js";
import { studentService } from "../../../users/students/index.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { admitCardPdfService, admitCardService } from "../../../academics/admit-cards/index.js";
import { attendanceService, lowAttendanceService } from "../../../academics/attendance/index.js";
import { calendarService } from "../../../academics/calendar/index.js";
import { enrollmentService } from "../../../academics/enrollments/index.js";
import { reportCardPdfService, reportSnapshotService } from "../../../academics/report-cards/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { teachingScope } from "../../../academics/teacher-assignments/index.js";
import { timetableService } from "../../../academics/timetable/index.js";
import { studentAccess } from "../../shared/services/studentAccess.service.js";

const sectionName = section => (section ? `${section.class?.className}-${section.sectionName}` : null);

export const learningService = {
  /* Students the caller can see, with their current class and roll number, and every year
     they were enrolled in (newest first): the years the portal's pages can be switched to */
  students: async ctx => {
    const ids = await studentAccess.visibleStudentIds(ctx);
    const [students, year] = await Promise.all([
      studentService.findManyByIds(ctx, ids),
      academicYearService.findCurrent(ctx)
    ]);
    /* Siblings share years: each is read once */
    const yearsById = new Map();
    const yearOf = id => {
      if (!yearsById.has(id)) yearsById.set(id, academicYearService.findById(ctx, id));
      return yearsById.get(id);
    };

    return Promise.all(
      students.map(async student => {
        /* O2: the reads of one child run side by side (each is a round trip) */
        const [enrollment, enrollments] = await Promise.all([
          year ? enrollmentService.findForStudent(ctx, student.id, year.id) : null,
          enrollmentService.findAllForStudent(ctx, student.id)
        ]);
        const yearsOf = async () =>
          (
            await Promise.all(
              enrollments.map(async e => {
                const [y, inSection] = await Promise.all([
                  yearOf(e.academicYearId),
                  sectionService.findById(ctx, e.sectionId)
                ]);
                return (
                  y && {
                    academicYearId: y.id,
                    yearName: y.yearName,
                    startDate: y.startDate,
                    endDate: y.endDate,
                    isCurrent: Boolean(y.isCurrent),
                    archived: Boolean(y.archivedAt),
                    sectionId: e.sectionId,
                    section: sectionName(inSection),
                    rollNumber: e.rollNumber,
                    status: e.status
                  }
                );
              })
            )
          )
            .filter(Boolean)
            .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
        const [section, years] = await Promise.all([
          enrollment ? sectionService.findById(ctx, enrollment.sectionId) : null,
          yearsOf()
        ]);
        return {
          id: student.id,
          userId: student.userId,
          studentCode: student.studentCode,
          admissionNumber: student.admissionNumber,
          firstName: student.user?.firstName,
          lastName: student.user?.lastName,
          current: enrollment
            ? {
                academicYearId: year.id,
                sectionId: section?.id,
                section: sectionName(section),
                rollNumber: enrollment.rollNumber,
                status: enrollment.status
              }
            : null,
          years
        };
      })
    );
  },

  /* The caller's children (or themselves) whose attendance this year is under the threshold */
  attendanceAlerts: async ctx => lowAttendanceService.forStudents(ctx, await learningService.students(ctx)),

  /* The section's week in the year (the header's, else the current one) */
  timetable: async (ctx, studentId) => {
    const enrollment = await studentAccess.assertYear(ctx, studentId);
    if (!enrollment) throw notFound("Current enrollment");
    return timetableService.forSection(ctx, enrollment.sectionId);
  },

  attendance: async (ctx, studentId, query) => {
    await studentAccess.assertYear(ctx, studentId);
    return attendanceService.studentAttendance(ctx, studentId, { ...query, academicYearId: ctx.academicYearId });
  },

  /* The published version of each exam and assessment scheme, exactly as published (report snapshots).
     ?academicYearId= (older clients) names the year like the header; either must be one the student
     was enrolled in. */
  reportCards: async (ctx, studentId, query) => {
    await studentAccess.assertYear(ctx, studentId);
    return reportSnapshotService.forFamily(ctx, studentId, {
      ...query,
      academicYearId: query.academicYearId ?? ctx.academicYearId
    });
  },

  /* Rendered from the published snapshot, never from live marks */
  reportCardPdf: async (ctx, studentId, query) => {
    await studentAccess.assert(ctx, studentId);
    return reportCardPdfService.renderSnapshot(ctx, await reportSnapshotService.familySnapshot(ctx, studentId, query));
  },

  /* The year's issued admit cards (none for a student who is not eligible) */
  admitCards: async (ctx, studentId) => {
    await studentAccess.assertYear(ctx, studentId);
    return admitCardService.forStudent(ctx, studentId, { academicYearId: ctx.academicYearId });
  },

  admitCardPdf: async (ctx, studentId, admitCardId) => {
    await studentAccess.assert(ctx, studentId);
    return admitCardPdfService.renderOne(ctx, await admitCardService.issuedToStudent(ctx, studentId, admitCardId));
  },

  calendar: (ctx, query) => calendarService.list(ctx, query),

  /* Teachers: weekly timetable and the sections they teach this year */
  teacherTimetable: async ctx => {
    const teacher = await teacherService.findByUserId(ctx, ctx.userId);
    if (!teacher) throw notFound("Teacher profile");
    return timetableService.forTeacher(ctx, teacher.id, await academicYearService.requireCurrent(ctx));
  },

  /* The current year's sections from the teacher's scope (D-11), with their role in each */
  teacherSections: async ctx => {
    const scope = await teachingScope.of(ctx);
    if (!scope?.teacherId) throw notFound("Teacher profile");
    const year = await academicYearService.requireCurrent(ctx);
    const inYear = new Map((await sectionService.findAllInYear(ctx, year.id)).map(section => [section.id, section]));
    const sectionIds = await teachingScope.sectionIds(ctx);

    return sectionIds
      .filter(sectionId => inYear.has(sectionId))
      .map(sectionId => ({
        sectionId,
        section: sectionName(inYear.get(sectionId)),
        isClassTeacher: scope.classTeacherOf.has(sectionId),
        isDeputyClassTeacher: scope.deputyOf.has(sectionId),
        subjectIds: [...(scope.subjectsBySection.get(sectionId) ?? [])]
      }));
  }
};
