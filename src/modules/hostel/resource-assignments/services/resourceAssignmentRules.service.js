/* Shared pieces of resource assignments: detail columns, row presentation, end/reopen fields,
   and the checks for overlaps, plans, capacity and the bed allocation's dates */
import { eq, notInArray } from "drizzle-orm";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { resourceService } from "../../resources/index.js";
import { PLAN_TYPES } from "../../shared/constants/hostel.constants.js";
import { describeRange, overlapsRange, peakUsage, phaseOf } from "../../shared/utils/dateRange.util.js";
import { fullName, resourceLabel } from "../../shared/utils/hostel.util.js";
import { hostelResourceAssignments as assignments } from "../models/hostelResourceAssignment.schema.js";
import { hostelResourceAssignmentRepository as repository } from "../repositories/hostelResourceAssignment.repository.js";

/* The follow-up pieces reach the resources entry through here: a second import of it from this
   submodule would add an import cycle inside hostel (npm run check:cycles counts them) */
export { resourceService };

const studentColumns = {
  columns: { id: true, studentCode: true, admissionNumber: true },
  with: { user: { columns: { firstName: true, lastName: true } } }
};

export const resourceColumns = {
  columns: {
    id: true,
    hostelId: true,
    roomId: true,
    name: true,
    resourceType: true,
    customType: true,
    capacity: true,
    monthlyFee: true
  }
};

const roomColumns = { columns: { id: true, roomNumber: true, floor: true } };

export const withDetails = {
  resource: { ...resourceColumns, with: { room: roomColumns } },
  student: studentColumns,
  allocation: {
    columns: { id: true, roomId: true, bedNumber: true, fromDate: true, toDate: true, status: true },
    with: { room: roomColumns }
  }
};

export const isActive = eq(assignments.status, "ACTIVE");
export const today = ctx => tenantToday(ctx.tenantId);
export const present = (row, day) => row && { ...row, phase: phaseOf(row, day) };
/* `room`: the room of the bed it is tied to, else the room the resource belongs to (null for
   a standalone hostel-wide resource) */
export const presentDetailed = (row, day) =>
  row && { ...present(row, day), room: row.allocation?.room ?? row.resource?.room ?? null };
export const appendNote = (existing, note) => (note ? (existing ? `${existing}\n${note}` : note) : undefined);
export const ending = (ctx, reason) => ({ endReason: reason, endedAt: new Date(), endedBy: ctx.userId ?? null });
export const reopened = { endReason: null, endedAt: null, endedBy: null };
const except = ids => ids.length && notInArray(assignments.id, ids);

/* Why `student` cannot hold `resource` for `range` (null when they can):
   - they already hold it on one of those days (409)
   - they are already on another plan of the same kind (409)
   - it is taken (capacity 1, 409) or full on some day (422); a null capacity has no cap */
export const problemWith = async (ctx, { resource, student, range, exceptIds = [] }, { dbc }) => {
  const label = resourceLabel(resource);
  const overlapping = [isActive, overlapsRange(assignments, range.fromDate, range.toDate), except(exceptIds)].filter(
    Boolean
  );

  const own = await repository.findOne(
    ctx.tenantId,
    [eq(assignments.resourceId, resource.id), eq(assignments.studentId, student.id), ...overlapping],
    { dbc }
  );
  if (own) return conflict(`${student.name} already holds ${label} ${describeRange(own)}`);

  if (PLAN_TYPES.includes(resource.resourceType)) {
    const plan = await repository.findOne(
      ctx.tenantId,
      [eq(assignments.studentId, student.id), eq(assignments.planType, resource.resourceType), ...overlapping],
      { dbc, with: { resource: resourceColumns } }
    );
    if (plan) return conflict(`${student.name} is already on ${resourceLabel(plan.resource)} ${describeRange(plan)}`);
  }

  if (resource.capacity === null) return null;
  const holders = await repository.findMany(ctx.tenantId, {
    dbc,
    conditions: [eq(assignments.resourceId, resource.id), ...overlapping],
    with: { student: studentColumns }
  });
  const { peak, day } = peakUsage(holders, range.fromDate, range.toDate);
  if (peak < resource.capacity) return null;
  if (resource.capacity === 1) {
    const [holder] = holders;
    return conflict(`${label} is held by ${fullName(holder.student.user)} ${describeRange(holder)}`);
  }
  return unprocessable(`${label} is full on ${day} (${resource.capacity} of ${resource.capacity} places taken)`);
};

/* A tied assignment lies within its bed allocation */
export const assertWithinAllocation = (range, allocation) => {
  const endsInside = allocation.toDate === null || (range.toDate !== null && range.toDate <= allocation.toDate);
  if (range.fromDate < allocation.fromDate || !endsInside) {
    throw unprocessable(`The assignment must fall within its bed allocation (${describeRange(allocation)})`);
  }
};

export const lockResource = async (ctx, resourceId, { dbc }) => {
  const [resource] = await resourceService.lockForUpdate(ctx, [resourceId], { dbc });
  return resource ?? null;
};
