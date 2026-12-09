import { fromMinor, toMinor } from "../../../../common/money/money.js";
import { daysBetween } from "../../../../common/utils/date.util.js";

/* Fee arithmetic in integer minor units (paise). See D-17, D-18 and D-19. */

const total = values => values.reduce((sum, value) => sum + value, 0);

/* Basis points of a 2-decimal percentage: 33.33 -> 3333 */
const basisPoints = percent => Math.round(Number(percent) * 100);

/* Split `minor` over installments by share (percentages adding up to 100).
   Every installment but the last is rounded down to the paisa and the last takes
   the remainder, so the parts add up exactly and none is negative. */
export const splitByShares = (minor, shares) => {
  const parts = shares.slice(0, -1).map(share => Math.floor((minor * basisPoints(share)) / 10_000));
  return [...parts, minor - total(parts)];
};

const appliesTo = (concession, feeHeadId) =>
  !concession.feeHeadIds?.length || concession.feeHeadIds.includes(feeHeadId);

/* A student's concessions applied to a structure's items for the whole year.
     items:       [{ feeHeadId, amount }]                         annual amounts
     concessions: [{ id, name, category, concessionType, value, feeHeadIds }]
   Concessions stack. PERCENT ones take their share of each matching item's gross
   (10% + 20% = 30%, not compounded). FIXED ones are annual amounts, taken after the
   percentages and split over the matching items in proportion to what is left, to the
   paisa (the shares add up to the concession, capped at what is left).
   An item's discount never exceeds the item.
   -> [{ feeHeadId, grossMinor, allocations: [{ concession, minor }] }] */
export const annualFees = (items, concessions) => {
  const rows = items.map(item => ({ feeHeadId: item.feeHeadId, grossMinor: toMinor(item.amount), allocations: [] }));
  const left = row => row.grossMinor - total(row.allocations.map(a => a.minor));
  const take = (row, concession, minor) => {
    const taken = Math.min(minor, left(row));
    if (taken > 0) row.allocations.push({ concession, minor: taken });
  };

  for (const concession of concessions.filter(c => c.concessionType === "PERCENT")) {
    for (const row of rows.filter(r => appliesTo(concession, r.feeHeadId))) {
      take(row, concession, Math.round((row.grossMinor * basisPoints(concession.value)) / 10_000));
    }
  }

  for (const concession of concessions.filter(c => c.concessionType === "FIXED")) {
    const targets = rows.filter(r => appliesTo(concession, r.feeHeadId) && left(r) > 0);
    const pool = total(targets.map(left));
    if (!pool) continue;
    const minor = Math.min(toMinor(concession.value), pool);
    /* Each item's share rounded down; the remainder paise go on the last item, and whatever
       does not fit there on the items before it (backwards), so the concession is taken in
       full: never more than an item has left, and the total never exceeds the pool (AR-INT3-1) */
    const shares = targets.map(row => Math.floor((minor * left(row)) / pool));
    let remainder = minor - total(shares);
    for (let index = targets.length - 1; index >= 0 && remainder > 0; index--) {
      const extra = Math.min(remainder, left(targets[index]) - shares[index]);
      shares[index] += extra;
      remainder -= extra;
    }
    targets.forEach((row, index) => take(row, concession, shares[index]));
  }
  return rows;
};

/* One fee head's year over the installments: the gross split by the plan's shares first, then
   each concession split the same way within what each installment's gross has left (a part
   that does not fit goes to the installments with room, from the last backwards).
   The gross of an installment depends only on the structure and the plan, never on the
   concessions, so the installments' gross adds up to the structure's amount even when the
   concessions change mid-year and only the later installments are billed with the new ones
   (AUD-139). Net is gross minus the concessions, so the three always agree.
   -> { gross: [minor], concessions: [[minor per installment] per allocation] } */
const installmentSplit = (row, shares) => {
  const gross = splitByShares(row.grossMinor, shares);
  const room = [...gross];
  const concessions = row.allocations.map(allocation => {
    const parts = splitByShares(allocation.minor, shares).map((part, index) => {
      const taken = Math.min(part, room[index]);
      room[index] -= taken;
      return taken;
    });
    let rest = allocation.minor - total(parts);
    for (let index = parts.length - 1; index >= 0 && rest > 0; index--) {
      const extra = Math.min(rest, room[index]);
      parts[index] += extra;
      room[index] -= extra;
      rest -= extra;
    }
    return parts;
  });
  return { gross, concessions };
};

/* The lines of installment number `index` (0-based) for a student's annual fees (see
   installmentSplit): gross by the plan's shares, the concessions within it, net the rest.
   -> [{ feeHeadId, amount, discount, netAmount, concessions: [{ concession, amount }] }] */
export const installmentLines = (annual, shares, index) =>
  annual.map(row => {
    const split = installmentSplit(row, shares);
    const grossMinor = split.gross[index];
    const concessions = row.allocations
      .map((a, k) => ({ concession: a.concession, minor: split.concessions[k][index] }))
      .filter(a => a.minor > 0);
    const discountMinor = total(concessions.map(a => a.minor));
    return {
      feeHeadId: row.feeHeadId,
      amount: fromMinor(grossMinor),
      discount: fromMinor(discountMinor),
      netAmount: fromMinor(grossMinor - discountMinor),
      concessions: concessions.map(a => ({ concession: a.concession, amount: fromMinor(a.minor) }))
    };
  });

/* Late fee on `today` for an invoice due on `dueDate` under a rule (null = none).
   The delay is counted from the end of the grace period. The slab containing the
   delay decides the fee: a FIXED slab's amount is the fee; a PER_DAY slab adds its
   amount for each of its days to the fee owed when the slab began. The rule's
   maximum caps the result. */
export const lateFeeFor = (rule, dueDate, today) => {
  if (!rule?.slabs?.length) return 0;
  const delay = daysBetween(dueDate, today) - (rule.graceDays ?? 0);
  if (delay <= 0) return 0;

  let feeMinor = 0;
  for (const slab of [...rule.slabs].sort((a, b) => a.fromDay - b.fromDay)) {
    if (delay < slab.fromDay) break;
    const lastDay = Math.min(delay, slab.toDay ?? Infinity);
    feeMinor =
      slab.chargeType === "FIXED"
        ? toMinor(slab.amount)
        : feeMinor + toMinor(slab.amount) * (lastDay - slab.fromDay + 1);
  }
  if (rule.maxAmount !== null && rule.maxAmount !== undefined) feeMinor = Math.min(feeMinor, toMinor(rule.maxAmount));
  return fromMinor(feeMinor);
};

/* Invoice status after `amountPaid` of `total` has been paid (a fully concessioned invoice is PAID) */
export const statusFor = (invoiceTotal, amountPaid) => {
  const paid = toMinor(amountPaid);
  if (paid >= toMinor(invoiceTotal)) return "PAID";
  return paid > 0 ? "PARTIALLY_PAID" : "ISSUED";
};
