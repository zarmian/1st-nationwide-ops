/**
 * Officers' standing pay — what they're paid for being on duty, besides the
 * pay for each job, patrol or shift. Finance adds it to officer pay so the
 * cost there is the full one, matching payroll (lib/payroll.ts) and payslips:
 *
 *   - South Mobile rota shifts: each day / night shift that has started, at
 *     its per-shift rate (lib/rotaPay.ts — the same rule as payroll).
 *   - Monthly retainers (North Mobile, office staff): the person's own "per
 *     month" rate, else the company default — as payroll. Added day by day:
 *     each UK day of the window, up to today, counts the month's amount ÷ its
 *     number of days. So a whole past month is the full retainer, the amount
 *     payroll pays, and the current month shows the days so far.
 *   - Manual pay adjustments dated in the window (bonuses, deductions), as
 *     payroll.
 *
 * Like payroll, it covers our active officers and office staff. It isn't
 * tied to any customer or site, so per-account figures show it as a line of
 * its own and the hidden-accounts declutter doesn't apply to it.
 */
import { prisma } from "@/lib/db";
import { ukDayString } from "@/lib/dates";
import { addDays } from "@/lib/rota";
import { loadSouthShiftPay } from "@/lib/rotaPay";

const round2 = (n: number) => Math.round(n * 100) / 100;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * A monthly amount added day by day over the UK days of [from, to], up to
 * `now`: each day counts the amount ÷ the days in its month.
 */
export function accrueMonthly(
  monthly: number,
  from: Date,
  to: Date,
  now: Date,
): { amount: number; days: number } {
  const end = to.getTime() < now.getTime() ? to : now;
  if (!monthly || end.getTime() < from.getTime()) return { amount: 0, days: 0 };
  const last = ukDayString(end);
  let amount = 0;
  let days = 0;
  for (let d = ukDayString(from); d <= last && days < 3700; d = addDays(d, 1)) {
    const [y, m] = d.split("-").map(Number);
    amount += monthly / daysInMonth(y!, m!);
    days++;
  }
  return { amount: round2(amount), days };
}

export type StandingPayLine = {
  officerId: string;
  name: string;
  /** South Mobile shifts worked in the window (day + night). */
  southShifts: number;
  southShiftPay: number;
  /** South shifts paying nothing yet because no per-shift rate is set. */
  unpricedShifts: number;
  /** Monthly retainer, added day by day. */
  retainer: number;
  /** Manual pay adjustments (signed). */
  adjustments: number;
  /** southShiftPay + retainer + adjustments. */
  total: number;
};

export type StandingPay = {
  /** People with any standing pay (or unpriced shifts), biggest first. */
  rows: StandingPayLine[];
  byOfficer: Map<string, StandingPayLine>;
  totals: {
    southShiftPay: number;
    retainer: number;
    adjustments: number;
    total: number;
    unpricedShifts: number;
  };
};

export async function loadStandingPay(
  from: Date,
  to: Date,
  opts: { now?: Date; officerId?: string } = {},
): Promise<StandingPay> {
  const now = opts.now ?? new Date();
  const only = opts.officerId ? { id: opts.officerId } : {};
  const [staff, retainerRates, adjustments, south] = await Promise.all([
    prisma.user.findMany({
      where: { active: true, role: { in: ["OFFICER", "DISPATCHER"] }, ...only },
      select: { id: true, name: true },
    }),
    // Retainers are the "per month" officer rates (as payroll).
    prisma.officerRate.findMany({
      where: { unit: "PER_MONTH" },
      select: { officerId: true, amount: true },
    }),
    prisma.payAdjustment.groupBy({
      by: ["officerId"],
      where: {
        date: { gte: from, lte: to },
        ...(opts.officerId ? { officerId: opts.officerId } : {}),
      },
      _sum: { amount: true },
    }),
    loadSouthShiftPay(from, to, { now, officerId: opts.officerId }),
  ]);

  const defaultRetainer = retainerRates.find((r) => r.officerId === null);
  const ownRetainer = new Map<string, number>();
  for (const r of retainerRates) if (r.officerId) ownRetainer.set(r.officerId, Number(r.amount));
  const adjustmentBy = new Map(adjustments.map((a) => [a.officerId, Number(a._sum.amount ?? 0)]));

  const rows: StandingPayLine[] = [];
  for (const s of staff) {
    const monthly = ownRetainer.get(s.id) ?? (defaultRetainer ? Number(defaultRetainer.amount) : 0);
    const retainer = accrueMonthly(monthly, from, to, now).amount;
    const shifts = south.get(s.id);
    const southShiftPay = shifts?.amount ?? 0;
    const adj = adjustmentBy.get(s.id) ?? 0;
    const line: StandingPayLine = {
      officerId: s.id,
      name: s.name,
      southShifts: shifts?.shifts ?? 0,
      southShiftPay: round2(southShiftPay),
      unpricedShifts: shifts?.unpricedShifts ?? 0,
      retainer,
      adjustments: round2(adj),
      total: round2(southShiftPay + retainer + adj),
    };
    if (line.total !== 0 || line.southShifts > 0) rows.push(line);
  }
  rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const sum = (f: (l: StandingPayLine) => number) => round2(rows.reduce((n, l) => n + f(l), 0));
  return {
    rows,
    byOfficer: new Map(rows.map((r) => [r.officerId, r])),
    totals: {
      southShiftPay: sum((l) => l.southShiftPay),
      retainer: sum((l) => l.retainer),
      adjustments: sum((l) => l.adjustments),
      total: sum((l) => l.total),
      unpricedShifts: rows.reduce((n, l) => n + l.unpricedShifts, 0),
    },
  };
}
