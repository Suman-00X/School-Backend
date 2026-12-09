import { z } from "../../../../common/validation/zod.js";
import {
  code,
  id,
  idParams,
  listQuery,
  name,
  optionalText,
  patchBody,
  timeOfDay
} from "../../../../common/validation/schemas.js";

const time = () => timeOfDay("07:30");

const routeCode = () => code(/^[A-Z0-9_-]{1,20}$/, "must be 1-20 letters, digits, - or _");

/* `id` keeps an existing stop (and its assignments); stops without one are new */
const stop = z.object({
  id: id().optional(),
  name: name(100),
  /* Omit on every stop to number them in the order sent */
  sequence: z.number().int().positive().max(500).optional(),
  pickupTime: time().optional(),
  dropTime: time().optional(),
  landmark: optionalText(200),
  monthlyFee: z.number().min(0).max(1_000_000).multipleOf(0.01).default(0),
  /* Price the stop by a fee slab instead of its own monthlyFee */
  feeSlabId: id().nullable().optional()
});

const allDistinct = (list, key) => {
  const values = list.map(key).filter(value => value !== undefined);
  return new Set(values).size === values.length;
};

const seconds = t => (t.length === 5 ? `${t}:00` : t);
const shortTime = t => t.slice(0, 5);

/* Times along the stop order (by sequence when given, else as sent). Pickups run forward:
   a stop is never picked up before the one ahead of it. Drops may run either way (the
   return trip often goes back down the route, or round it again) but must keep to one
   direction. Each problem is reported on the stop that breaks the order. */
export const checkStopTimes = (list, ctx) => {
  const ordered = list
    .map((stop, index) => ({ stop, index }))
    .sort((a, b) => (a.stop.sequence ?? a.index) - (b.stop.sequence ?? b.index));
  const label = position => `stop ${position + 1}`;

  let previous = null;
  ordered.forEach(({ stop, index }, position) => {
    if (!stop.pickupTime) return;
    if (previous && seconds(stop.pickupTime) < seconds(previous.time)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "pickupTime"],
        message: `must not be before ${label(previous.position)}'s pickup at ${shortTime(previous.time)}`
      });
    }
    previous = { time: stop.pickupTime, position };
  });

  let direction = 0;
  let last = null;
  ordered.forEach(({ stop, index }, position) => {
    if (!stop.dropTime) return;
    if (last) {
      const step = Math.sign(seconds(stop.dropTime).localeCompare(seconds(last.time)));
      if (step && direction && step !== direction) {
        ctx.addIssue({
          code: "custom",
          path: [index, "dropTime"],
          message: `must keep to one direction along the route: ${label(last.position)} drops at ${shortTime(
            last.time
          )}, so this stop must drop ${direction > 0 ? "at or after" : "at or before"} that`
        });
        return;
      }
      direction ||= step;
    }
    last = { time: stop.dropTime, position };
  });
};

/* The full, ordered list of a route's stops */
const stops = z
  .array(stop)
  .min(1)
  .max(100)
  .refine(list => list.every(s => s.sequence === undefined) || list.every(s => s.sequence !== undefined), {
    message: "must give a sequence on every stop or on none"
  })
  .refine(list => allDistinct(list, s => s.sequence), { message: "must not repeat a sequence" })
  .refine(list => allDistinct(list, s => s.name.toLowerCase()), { message: "must not repeat a stop name" })
  .refine(list => allDistinct(list, s => s.id), { message: "must not repeat a stop id" })
  .superRefine(checkStopTimes);

const fields = {
  name: name(100),
  code: routeCode(),
  vehicleId: id().nullable(),
  description: optionalText(),
  stops
};

const params = idParams("routeId");

export const routeValidators = {
  create: {
    body: z.object({
      ...fields,
      /* Generated (RT-001) when omitted */
      code: routeCode().optional(),
      vehicleId: id().nullable().optional(),
      stops: stops.refine(list => list.every(s => !s.id), { message: "must not include ids when creating a route" })
    })
  },
  list: { query: listQuery({ vehicleId: id().optional() }) },
  getById: { params },
  update: { params, body: patchBody(z.object(fields)) },
  remove: { params }
};
