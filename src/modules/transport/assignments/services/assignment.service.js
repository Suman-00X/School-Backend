import { and, asc, eq, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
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

/* A seat whose end is recorded still holds its place until its last day (N1): it counts
   against the vehicle's seats, stays on the roster and keeps its route and stop in use.
   `status` is stored as ENDED once an end is recorded; reads show it ACTIVE until the
   last day has passed. */
const riding = today => or(eq(assignments.status, "ACTIVE"), gte(assignments.endDate, today));
const ridingOn = (assignment, today) => assignment.status === "ACTIVE" || assignment.endDate >= today;

/* An assignment read with its stop's effectiveMonthlyFee (the slab's fee when it has one)
   and its status as of today */
const priced = (assignment, today) => ({
  ...assignment,
  status: ridingOn(assignment, today) ? "ACTIVE" : "ENDED",
  stop: withFee(assignment.stop)
});

const STATUS_FILTER = {
  ACTIVE: riding,
  ENDED: today => and(eq(assignments.status, "ENDED"), lt(assignments.endDate, today))
};

/* One seat per student: the one in use today, else the next one (a student's seats never
   share a day, so among the seats not over yet the earliest is that one) */
const firstPerStudent = rows => {
  const seen = new Set();
  return [...rows]
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .filter(row => !seen.has(row.studentId) && seen.add(row.studentId));
};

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

/* Most seats taken on any one day from `from` to `to` (open-ended when null) */
const peakSeats = (rows, from, to) => {
  const changes = [];
  for (const row of rows) {
    const start = maxDate(row.startDate, from);
    const end = to && (!row.endDate || row.endDate > to) ? to : row.endDate;
    if (end && end < start) continue;
    changes.push([start, 1]);
    if (end) changes.push([addDays(end, 1), -1]);
  }
  /* A seat freed on a day is free for one starting that day */
  changes.sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
  let taken = 0;
  let peak = 0;
  for (const [, change] of changes) peak = Math.max(peak, (taken += change));
  return peak;
};

/* Lock the route and claim a seat on it from `from` (to `to`, or open-ended): the stop
   must be on the route and the route's vehicle must have a free seat on each of those
   days, seats that end later counted until their last day. Concurrent requests for the
   last seat queue on the route lock, so exactly one of them gets it. */
const takeSeat = async (ctx, { routeId, stopId, academicYearId, from, to = null }, dbc) => {
  const route = await routeService.lockForUpdate(ctx, routeId, { dbc });
  if (!route) throw unprocessable("routeId does not refer to an existing route");
  const stop = await routeService.findStop(ctx, routeId, stopId, { dbc });
  if (!stop) throw unprocessable(`The selected stop is not on ${routeLabel(route)}`);
  if (!route.vehicleId) {
    throw unprocessable(`${routeLabel(route)} has no vehicle yet; assign one before adding students`);
  }
  const vehicle = await vehicleService.findById(ctx, route.vehicleId, { dbc });
  const seats = await assignmentRepository.findMany(ctx.tenantId, {
    conditions: [
      eq(assignments.routeId, routeId),
      eq(assignments.academicYearId, academicYearId),
      or(isNull(assignments.endDate), gte(assignments.endDate, from)),
      to && lte(assignments.startDate, to)
    ].filter(Boolean),
    dbc
  });
  const assigned = peakSeats(seats, from, to);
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
    const today = await tenantToday(ctx.tenantId);
    const result = await assignmentRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withDetails,
      conditions: [
        eq(assignments.academicYearId, ctx.academicYearId),
        routeId && eq(assignments.routeId, routeId),
        stopId && eq(assignments.stopId, stopId),
        studentId && eq(assignments.studentId, studentId),
        status && STATUS_FILTER[status](today)
      ].filter(Boolean)
    });
    return { ...result, rows: result.rows.map(row => priced(row, today)) };
  },

  getById: async (ctx, assignmentId) => {
    const assignment = await assignmentRepository.findById(ctx.tenantId, assignmentId, { with: withDetails });
    if (!assignment) throw notFound("Transport assignment");
    return priced(assignment, await tenantToday(ctx.tenantId));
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
      const seat = await takeSeat(ctx, { routeId, stopId, academicYearId: year.id, from: start }, tx);
      const created = await assignmentRepository.create(
        ctx.tenantId,
        { academicYearId: year.id, studentId, routeId, stopId, direction, startDate: start, notes },
        { dbc: tx }
      );
      return { id: created.id, vehicle: seat.vehicle };
    });
    return withVehicleCheck(ctx, await announce(ctx, await assignmentService.getById(ctx, id)), vehicle);
  },

  /* For jobs: a student's assignments in a year that are not over yet */
  activeForStudent: async (ctx, studentId, academicYearId) =>
    assignmentRepository.findMany(ctx.tenantId, {
      conditions: [
        eq(assignments.studentId, studentId),
        eq(assignments.academicYearId, academicYearId),
        riding(await tenantToday(ctx.tenantId))
      ]
    }),

  /* Stop using transport. endDate (default today) is the last day of use. A seat whose
     last day is still ahead may be ended again, on an earlier day only. */
  end: async (ctx, assignmentId, { endDate }) => {
    await transaction(async tx => {
      const assignment = await assignmentRepository.lockForUpdate(ctx.tenantId, assignmentId, { dbc: tx });
      if (!assignment) throw notFound("Transport assignment");
      const today = await tenantToday(ctx.tenantId);
      if (!ridingOn(assignment, today)) throw conflict(`This assignment already ended on ${assignment.endDate}`);
      await academicYearService.assertWritable(ctx, assignment.academicYearId, "its transport assignments");
      const year = await academicYearService.findById(ctx, assignment.academicYearId);
      const last = endDate ?? maxDate(await defaultDate(ctx, year), assignment.startDate);
      if (last < assignment.startDate) {
        throw unprocessable(`endDate must be on or after the start date (${assignment.startDate})`);
      }
      if (assignment.endDate && last > assignment.endDate) {
        throw unprocessable(`endDate must be on or before ${assignment.endDate}, the last day already set`);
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
      const today = await tenantToday(ctx.tenantId);
      if (!ridingOn(current, today)) throw conflict("This assignment has ended; create a new assignment instead");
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
      /* A seat with its last day set: the new one takes over up to that day */
      const last = current.endDate;
      if (last && start > last) {
        throw unprocessable(`effectiveDate must be on or before ${last}, the seat's last day`);
      }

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
      const seat = await takeSeat(ctx, { routeId, stopId, academicYearId: year.id, from: start, to: last }, tx);
      const created = await assignmentRepository.create(
        ctx.tenantId,
        {
          academicYearId: year.id,
          studentId: current.studentId,
          routeId,
          stopId,
          direction: nextDirection,
          startDate: start,
          ...(last && { status: "ENDED", endDate: last, endedAt: new Date() }),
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

  /* Most seats the route has taken on any one day from today, in the year it has the most
     (vehicle swaps and shrinks, removing the route) */
  peakActiveCount: async (ctx, routeId, { dbc } = {}) => {
    const today = await tenantToday(ctx.tenantId);
    const rows = await assignmentRepository.findMany(ctx.tenantId, {
      conditions: [eq(assignments.routeId, routeId), riding(today)],
      dbc
    });
    const perYear = Map.groupBy(rows, row => row.academicYearId);
    return Math.max(0, ...[...perYear.values()].map(seats => peakSeats(seats, today, null)));
  },

  /* Map(routeId -> most seats taken on any one day from today in the year): what a seat
     from today would have to fit beside */
  activeCountsByRoute: async (ctx, routeIds, academicYearId) => {
    if (!routeIds.length) return new Map();
    const today = await tenantToday(ctx.tenantId);
    const rows = await assignmentRepository.findMany(ctx.tenantId, {
      conditions: [
        inArray(assignments.routeId, routeIds),
        eq(assignments.academicYearId, academicYearId),
        riding(today)
      ]
    });
    const perRoute = Map.groupBy(rows, row => row.routeId);
    return new Map([...perRoute].map(([routeId, seats]) => [routeId, peakSeats(seats, today, null)]));
  },

  /* Map(stopId -> students on seats not over yet), in one year or across years */
  activeCountsByStop: async (ctx, routeId, { academicYearId, dbc } = {}) =>
    assignmentRepository.countRidersBy(
      ctx.tenantId,
      assignments.stopId,
      await tenantToday(ctx.tenantId),
      [eq(assignments.routeId, routeId), academicYearId && eq(assignments.academicYearId, academicYearId)].filter(
        Boolean
      ),
      { dbc }
    ),

  /* A route's riders in a year (roster): seats not over yet, one per student */
  activeForRoute: async (ctx, routeId, academicYearId) =>
    firstPerStudent(
      await assignmentRepository.findMany(ctx.tenantId, {
        conditions: [
          eq(assignments.routeId, routeId),
          eq(assignments.academicYearId, academicYearId),
          riding(await tenantToday(ctx.tenantId))
        ],
        orderBy: asc(assignments.createdAt)
      })
    ),

  /* These students' seats not over yet in a year, one each, with route, vehicle and stop */
  activeForStudents: async (ctx, studentIds, academicYearId) => {
    if (!studentIds.length) return [];
    const today = await tenantToday(ctx.tenantId);
    const rows = await assignmentRepository.findMany(ctx.tenantId, {
      conditions: [
        inArray(assignments.studentId, studentIds),
        eq(assignments.academicYearId, academicYearId),
        riding(today)
      ],
      with: {
        route: { columns: { id: true, name: true, code: true }, with: { vehicle: true } },
        stop: STOP
      }
    });
    return firstPerStudent(rows).map(row => priced(row, today));
  },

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
