import { asc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays, maxDate, minDate } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { enrollmentService } from "../../../academics/enrollments/index.js";
import { studentService } from "../../../users/students/index.js";
import { routeService } from "../../routes/index.js";
import { stopMonthlyFee, withFee } from "../../shared/utils/fees.util.js";
import { routeLabel } from "../../shared/utils/format.util.js";
import { vehicleService } from "../../vehicles/index.js";
import { expiredDocuments } from "../../shared/utils/documents.util.js";
import { transportAssignments as assignments } from "../models/assignment.schema.js";
import { assignmentRepository } from "../repositories/assignment.repository.js";
import { fullName } from "../../../../common/utils/format.util.js";

const STOP_COLUMNS = {
  id: true,
  name: true,
  sequence: true,
  pickupTime: true,
  dropTime: true,
  landmark: true,
  monthlyFee: true
};

/* The stop with its fee slab, so a read can show what the stop is billed at */
const STOP = { columns: STOP_COLUMNS, with: { feeSlab: { columns: { id: true, name: true, monthlyFee: true } } } };

const withDetails = {
  student: {
    columns: { id: true, studentCode: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  },
  route: { columns: { id: true, name: true, code: true } },
  stop: STOP
};

/* An assignment read with its stop's effectiveMonthlyFee (the slab's fee when it has one) */
const priced = assignment => ({ ...assignment, stop: withFee(assignment.stop) });

const active = () => eq(assignments.status, "ACTIVE");

/* A student's transport use in a year changed (finance re-prices their unpaid transport invoices) */
export const TRANSPORT_USE_CHANGED = "transport.assignments.changed";
const announce = async (ctx, assignment) => {
  await publish(TRANSPORT_USE_CHANGED, {
    tenantId: ctx.tenantId,
    studentId: assignment.studentId,
    academicYearId: assignment.academicYearId
  });
  return assignment;
};

/* Today in the school's time zone, moved inside the academic year */
const defaultDate = async (ctx, year) =>
  minDate(maxDate(await tenantToday(ctx.tenantId), year.startDate), year.endDate);

const assertInYear = (field, value, year) => {
  if (value < year.startDate || value > year.endDate) {
    throw unprocessable(`${field} must fall within ${year.yearName} (${year.startDate} to ${year.endDate})`);
  }
};

/* The student behind an assignment request, actively enrolled in the year */
const enrolledStudent = async (ctx, studentId, year) => {
  const [student] = await studentService.findManyByIds(ctx, [studentId]);
  if (!student) throw unprocessable("studentId does not refer to an existing student");
  const enrollment = await enrollmentService.findForStudent(ctx, studentId, year.id);
  if (enrollment?.status !== "ACTIVE") {
    throw unprocessable(`${fullName(student.user)} is not enrolled in ${year.yearName}`);
  }
  return student;
};

const assertNoActive = async (ctx, student, year, dbc) => {
  const current = await assignmentRepository.findOne(
    ctx.tenantId,
    [eq(assignments.academicYearId, year.id), eq(assignments.studentId, student.id), active()],
    { dbc, with: { route: { columns: { name: true, code: true } } } }
  );
  if (current) {
    throw conflict(
      `${fullName(student.user)} already uses ${routeLabel(current.route)} in ${year.yearName}; change or end that assignment instead`
    );
  }
};

/* One seat per student per day, so a day is never billed twice: refuse a new seat from
   `from` (open-ended) that shares a day with another of the student's assignments in the
   year, ended ones included (billing counts them for the days they cover) */
const assertNoOverlap = async (ctx, student, year, { from }, dbc) => {
  const other = await assignmentRepository.findOne(
    ctx.tenantId,
    [
      eq(assignments.academicYearId, year.id),
      eq(assignments.studentId, student.id),
      or(isNull(assignments.endDate), gte(assignments.endDate, from))
    ],
    { dbc, with: { route: { columns: { name: true, code: true } } } }
  );
  if (!other) return;
  const until = other.endDate ? `until ${other.endDate}` : "with no end date";
  throw conflict(
    `${fullName(student.user)} uses ${routeLabel(other.route)} from ${other.startDate} ${until}; ` +
      `a new assignment must start after ${other.endDate ?? "that one ends"}`
  );
};

/* Lock the route and claim a seat on it: the stop must be on the route and the
   route's vehicle must have a free seat in the year. Concurrent requests for the
   last seat queue on the route lock, so exactly one of them gets it. */
const takeSeat = async (ctx, { routeId, stopId, academicYearId }, dbc) => {
  const route = await routeService.lockForUpdate(ctx, routeId, { dbc });
  if (!route) throw unprocessable("routeId does not refer to an existing route");
  const stop = await routeService.findStop(ctx, routeId, stopId, { dbc });
  if (!stop) throw unprocessable(`The selected stop is not on ${routeLabel(route)}`);
  if (!route.vehicleId) {
    throw unprocessable(`${routeLabel(route)} has no vehicle yet; assign one before adding students`);
  }
  const vehicle = await vehicleService.findById(ctx, route.vehicleId, { dbc });
  const assigned = await assignmentRepository.count(
    ctx.tenantId,
    [eq(assignments.routeId, routeId), eq(assignments.academicYearId, academicYearId), active()],
    { dbc }
  );
  if (assigned >= vehicle.capacity) {
    throw unprocessable(`${routeLabel(route)} is full (${assigned} of ${vehicle.capacity} seats)`);
  }
  return { route, stop, vehicle };
};

/* The new seat, flagged when its vehicle's documents ran out (allowed: U41) */
const withVehicleCheck = async (ctx, assignment, vehicle) => ({
  ...assignment,
  vehicleExpiredDocuments: expiredDocuments(vehicle, await tenantToday(ctx.tenantId))
});

export const assignmentService = {
  /* Year-scoped */
  list: async (ctx, { page, limit, routeId, stopId, studentId, status }) => {
    const result = await assignmentRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        eq(assignments.academicYearId, ctx.academicYearId),
        routeId && eq(assignments.routeId, routeId),
        stopId && eq(assignments.stopId, stopId),
        studentId && eq(assignments.studentId, studentId),
        status && eq(assignments.status, status)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(priced) };
  },

  getById: async (ctx, assignmentId) => {
    const assignment = await assignmentRepository.findById(ctx.tenantId, assignmentId, { with: withDetails });
    if (!assignment) throw notFound("Transport assignment");
    return priced(assignment);
  },

  /* A student starts using a route in the request's academic year */
  create: async (ctx, { studentId, routeId, stopId, direction, startDate, notes }) => {
    const year = ctx.academicYear;
    await academicYearService.assertWritable(ctx, year.id, "its transport assignments");
    const student = await enrolledStudent(ctx, studentId, year);
    const start = startDate ?? (await defaultDate(ctx, year));
    assertInYear("startDate", start, year);

    const { id, vehicle } = await transaction(async tx => {
      await assertNoActive(ctx, student, year, tx);
      await assertNoOverlap(ctx, student, year, { from: start }, tx);
      const seat = await takeSeat(ctx, { routeId, stopId, academicYearId: year.id }, tx);
      const created = await assignmentRepository.create(
        ctx.tenantId,
        { academicYearId: year.id, studentId, routeId, stopId, direction, startDate: start, notes },
        { dbc: tx }
      );
      return { id: created.id, vehicle: seat.vehicle };
    });
    return withVehicleCheck(ctx, await announce(ctx, await assignmentService.getById(ctx, id)), vehicle);
  },

  /* Stop using transport. endDate (default today) is the last day of use. */
  /* For jobs: a student's active assignments in a year */
  activeForStudent: (ctx, studentId, academicYearId) =>
    assignmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(assignments.studentId, studentId), eq(assignments.academicYearId, academicYearId), active()]
    }),

  end: async (ctx, assignmentId, { endDate }) => {
    await transaction(async tx => {
      const assignment = await assignmentRepository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
      if (!assignment) throw notFound("Transport assignment");
      if (assignment.status === "ENDED") throw conflict(`This assignment already ended on ${assignment.endDate}`);
      await academicYearService.assertWritable(ctx, assignment.academicYearId, "its transport assignments");
      const year = await academicYearService.findById(ctx, assignment.academicYearId);
      const last = endDate ?? maxDate(await defaultDate(ctx, year), assignment.startDate);
      if (last < assignment.startDate) {
        throw unprocessable(`endDate must be on or after the start date (${assignment.startDate})`);
      }
      assertInYear("endDate", last, year);
      await assignmentRepository.update(
        ctx.tenantId,
        assignmentId,
        { status: "ENDED", endDate: last, endedAt: new Date() },
        { dbc: tx }
      );
    });
    return announce(ctx, await assignmentService.getById(ctx, assignmentId));
  },

  /* Move a student to another route/stop in one transaction: the current assignment
     ends the day before effectiveDate and a new one starts on it. A seat replaced on its
     first day was never used: it is removed (not billed) rather than left as a one-day
     seat on the new one's first day, and the new one links to what it replaced. */
  change: async (ctx, assignmentId, { routeId, stopId, direction, effectiveDate }) => {
    const { id, vehicle } = await transaction(async tx => {
      const current = await assignmentRepository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
      if (!current) throw notFound("Transport assignment");
      if (current.status === "ENDED") throw conflict("This assignment has ended; create a new assignment instead");
      const nextDirection = direction ?? current.direction;
      if (current.routeId === routeId && current.stopId === stopId && current.direction === nextDirection) {
        throw unprocessable("The student already uses this route and stop");
      }

      await academicYearService.assertWritable(ctx, current.academicYearId, "its transport assignments");
      const year = await academicYearService.findById(ctx, current.academicYearId);
      const start = effectiveDate ?? maxDate(await defaultDate(ctx, year), current.startDate);
      if (start < current.startDate) {
        throw unprocessable(`effectiveDate must be on or after the current assignment's start (${current.startDate})`);
      }
      assertInYear("effectiveDate", start, year);

      const unused = start === current.startDate;
      await assignmentRepository.update(
        ctx.tenantId,
        assignmentId,
        unused
          ? { status: "ENDED", endDate: start, endedAt: new Date(), isActive: false }
          : { status: "ENDED", endDate: addDays(start, -1), endedAt: new Date() },
        { dbc: tx }
      );
      const [student] = await studentService.findManyByIds(ctx, [current.studentId]);
      await assertNoOverlap(ctx, student, year, { from: start }, tx);
      const seat = await takeSeat(ctx, { routeId, stopId, academicYearId: year.id }, tx);
      const created = await assignmentRepository.create(
        ctx.tenantId,
        {
          academicYearId: year.id,
          studentId: current.studentId,
          routeId,
          stopId,
          direction: nextDirection,
          startDate: start,
          previousAssignmentId: unused ? current.previousAssignmentId : current.id,
          notes: current.notes
        },
        { dbc: tx }
      );
      return { id: created.id, vehicle: seat.vehicle };
    });
    return withVehicleCheck(ctx, await announce(ctx, await assignmentService.getById(ctx, id)), vehicle);
  },

  /* For other submodules */

  /* Highest number of active assignments the route has in any one year */
  peakActiveCount: async (ctx, routeId, { dbc } = {}) => {
    const perYear = await assignmentRepository.countActiveBy(
      ctx.tenantId,
      assignments.academicYearId,
      [eq(assignments.routeId, routeId)],
      { dbc }
    );
    return Math.max(0, ...perYear.values());
  },

  /* Map(routeId -> active assignments in the year) */
  activeCountsByRoute: (ctx, routeIds, academicYearId) =>
    routeIds.length
      ? assignmentRepository.countActiveBy(ctx.tenantId, assignments.routeId, [
          inArray(assignments.routeId, routeIds),
          eq(assignments.academicYearId, academicYearId)
        ])
      : new Map(),

  /* Map(stopId -> active assignments), in one year or across years */
  activeCountsByStop: (ctx, routeId, { academicYearId, dbc } = {}) =>
    assignmentRepository.countActiveBy(
      ctx.tenantId,
      assignments.stopId,
      [eq(assignments.routeId, routeId), academicYearId && eq(assignments.academicYearId, academicYearId)].filter(
        Boolean
      ),
      { dbc }
    ),

  /* Active assignments of a route in a year (roster) */
  activeForRoute: (ctx, routeId, academicYearId) =>
    assignmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(assignments.routeId, routeId), eq(assignments.academicYearId, academicYearId), active()],
      orderBy: asc(assignments.createdAt)
    }),

  /* Active assignments of these students in a year, with route, vehicle and stop */
  activeForStudents: async (ctx, studentIds, academicYearId) =>
    studentIds.length
      ? (
          await assignmentRepository.findMany(ctx.tenantId, {
            conditions: [
              inArray(assignments.studentId, studentIds),
              eq(assignments.academicYearId, academicYearId),
              active()
            ],
            with: {
              route: { columns: { id: true, name: true, code: true }, with: { vehicle: true } },
              stop: STOP
            }
          })
        ).map(priced)
      : [],

  /* For transport billing (AUD-032): every assignment of the year (ended ones too, not
     removed ones), optionally of some students, as date ranges with what the stop costs a
     month (its fee slab's fee when it has one) -> [{ studentId, from, to, monthlyFee, label }] */
  billingSegments: async (ctx, academicYearId, studentIds, { dbc } = {}) => {
    if (studentIds && !studentIds.length) return [];
    const rows = await assignmentRepository.findMany(ctx.tenantId, {
      conditions: [
        eq(assignments.academicYearId, academicYearId),
        studentIds && inArray(assignments.studentId, studentIds)
      ].filter(Boolean),
      with: {
        route: { columns: { code: true, name: true } },
        stop: { columns: { name: true, monthlyFee: true }, with: { feeSlab: { columns: { monthlyFee: true } } } }
      },
      orderBy: [asc(assignments.startDate)],
      dbc
    });
    return rows.map(row => ({
      studentId: row.studentId,
      from: row.startDate,
      to: row.endDate,
      monthlyFee: stopMonthlyFee(row.stop),
      label: `${row.route.name}, ${row.stop.name}`
    }));
  }
};
