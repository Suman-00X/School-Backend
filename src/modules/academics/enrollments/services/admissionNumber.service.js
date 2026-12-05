import { db } from "../../../../common/database/postgres.js";
import { lockSequence, nextCode, pad, setSequence } from "../../../../common/sequences/sequence.service.js";
import { enrollmentPolicyRepository } from "../repositories/enrollmentPolicy.repository.js";

/* The school's continuous admission-number series (AUD-031). YEARLY schools keep the
   generated ADM<yy>-<serial> numbers (users/students, D-74). */
export const ADMISSION_SERIES_SCOPE = "ADMISSION-SERIES";

const format = (policy, n) => `${policy.admissionNumberPrefix}${pad(n, policy.admissionNumberWidth)}`;

/* "2019/0457" -> { prefix: "2019/", digits: "0457", n: 457 }; null without trailing digits */
const parse = number => {
  const match = /^(.*?)(\d+)$/.exec(number);
  return match && { prefix: match[1], digits: match[2], n: Number(match[2]) };
};

const view = (policy, last) => ({
  series: policy.admissionNumberSeries,
  prefix: policy.admissionNumberPrefix,
  width: policy.admissionNumberWidth,
  /* What the next admission will get (CONTINUOUS), or null (YEARLY: generated per year) */
  next: policy.admissionNumberSeries === "CONTINUOUS" ? format(policy, last + 1) : null
});

export const admissionNumbers = {
  /* The next number of the continuous series (inside the admission's transaction), or null
     when the school numbers per year */
  nextInSeries: async (ctx, { dbc = db } = {}) => {
    const policy = await enrollmentPolicyRepository.ensure(ctx.tenantId, { dbc });
    if (policy.admissionNumberSeries !== "CONTINUOUS") return null;
    return nextCode(ctx.tenantId, ADMISSION_SERIES_SCOPE, n => format(policy, n), { dbc });
  },

  /* { series, prefix, width, next } */
  get: async (ctx, { dbc = db } = {}) => {
    const policy = await enrollmentPolicyRepository.ensure(ctx.tenantId, { dbc });
    const last = await lockSequence(ctx.tenantId, ADMISSION_SERIES_SCOPE, { dbc });
    return view(policy, last);
  },

  /* The school chose its rule. next: the number the next admission gets (CONTINUOUS), which
     restarts the series there (numbers already held are still skipped) */
  set: async (ctx, { series, prefix, width, next }, { dbc = db } = {}) => {
    const policy = await enrollmentPolicyRepository.ensure(ctx.tenantId, { dbc });
    const changes = Object.fromEntries(
      Object.entries({
        admissionNumberSeries: series,
        admissionNumberPrefix: prefix,
        admissionNumberWidth: width
      }).filter(([, value]) => value !== undefined)
    );
    if (Object.keys(changes).length) await enrollmentPolicyRepository.update(ctx.tenantId, policy.id, changes, { dbc });
    if (next !== undefined) await setSequence(ctx.tenantId, ADMISSION_SERIES_SCOPE, next - 1, { dbc });
    return admissionNumbers.get(ctx, { dbc });
  },

  /* After an import kept a school's old numbers: carry on after the highest of them. The
     series is the most common prefix among the numbers ending in digits (ties: the one with
     the highest number), padded like its shortest number; the series never moves backwards.
     -> { series, prefix, width, next, highest } or null when no number ends in digits */
  continueAfter: async (ctx, numbers) => {
    const groups = new Map();
    for (const parsed of numbers.map(parse).filter(Boolean)) {
      const group = groups.get(parsed.prefix) ?? { prefix: parsed.prefix, count: 0, max: 0, width: Infinity };
      group.count++;
      group.max = Math.max(group.max, parsed.n);
      group.width = Math.min(group.width, parsed.digits.length);
      groups.set(parsed.prefix, group);
    }
    const [best] = [...groups.values()].sort((a, b) => b.count - a.count || b.max - a.max);
    if (!best) return null;
    const policy = await enrollmentPolicyRepository.ensure(ctx.tenantId);
    const sameSeries =
      policy.admissionNumberSeries === "CONTINUOUS" &&
      policy.admissionNumberPrefix === best.prefix &&
      policy.admissionNumberWidth === best.width;
    const last = sameSeries ? await lockSequence(ctx.tenantId, ADMISSION_SERIES_SCOPE, { dbc: db }) : 0;
    const result = await admissionNumbers.set(ctx, {
      series: "CONTINUOUS",
      prefix: best.prefix,
      width: best.width,
      next: Math.max(last, best.max) + 1
    });
    return { ...result, highest: `${best.prefix}${pad(best.max, best.width)}` };
  }
};
