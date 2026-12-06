/**
 * Billing calculator — resolves a customer-facing rate for an activity and
 * computes the amount to bill, given the activity's site, service type,
 * and (when relevant) actual duration.
 *
 * Design rules:
 *   1. The calculators (calculateBilling, calculatePay, mergeRates,
 *      durationMinutes, …) are pure: they take the rates (already loaded)
 *      and an activity descriptor and return a structured outcome, so
 *      they're trivial to unit-test. The helpers further down
 *      (billForSite, payForOfficer, applyBillingTo* / applyPayTo*,
 *      fillJobFinance / fillVisitFinance) load the rates and write the
 *      snapshot — those with a `db` argument on a transaction's client too.
 *   2. Snapshot model: the amount is written once onto the activity row
 *      (PatrolVisit.billedAmount / Job.billedAmount). Future rate changes
 *      don't retroactively alter past invoices.
 *   3. Per-hour rates need a duration. We accept it explicitly rather than
 *      derive it inside the function to keep it pure and testable.
 */
import { Prisma } from "@prisma/client";
import type { RateService, RateUnit, SiteRate } from "@prisma/client";
import { prisma } from "@/lib/db";
import { partnerStandardRates } from "@/lib/partnerStandardRates";

/** The database to read and write: the app's client, or a transaction's —
 *  so a snapshot can be part of the change that completes the activity. */
type Db = Prisma.TransactionClient;

export type BillingCalc = {
  amount: number;
  currency: string;
  service: RateService;
  unit: RateUnit;
  matchedRateId: string;
};

export type BillingMiss =
  | { ok: false; reason: "no_rate"; service: RateService }
  | { ok: false; reason: "duration_required"; service: RateService };

export type BillingResult = ({ ok: true } & BillingCalc) | BillingMiss;

type RateWithExcess = Pick<
  SiteRate,
  "id" | "service" | "amount" | "currency" | "unit"
> & {
  includedMinutes?: number | null;
  excessRatePerMin?: Prisma.Decimal | number | null;
};

/**
 * Pure calculator. Picks the first rate matching `service` from the supplied
 * `rates` array (already scoped to one site).
 *
 * For PER_HOUR rates the amount is rate × hours from `durationMinutes`.
 * For other units the amount is `rate.amount` as a one-off charge, plus an
 * excess-time surcharge when `durationMinutes` exceeds `includedMinutes`.
 * The excess is `(duration - includedMinutes) × excessRatePerMin`.
 */
export function calculateBilling(
  rates: RateWithExcess[],
  service: RateService,
  durationMinutes: number | null = null,
): BillingResult {
  const matched = rates.filter((r) => r.service === service);
  if (matched.length === 0) return { ok: false, reason: "no_rate", service };
  const rate = matched[0];

  if (rate.unit === "PER_HOUR") {
    if (durationMinutes == null || durationMinutes <= 0) {
      return { ok: false, reason: "duration_required", service };
    }
    const hours = durationMinutes / 60;
    const amount = Number(rate.amount) * hours;
    return {
      ok: true,
      amount: round2(amount),
      currency: rate.currency,
      service,
      unit: rate.unit,
      matchedRateId: rate.id,
    };
  }

  const base = Number(rate.amount);
  const excess = excessSurcharge(rate, durationMinutes);
  return {
    ok: true,
    amount: round2(base + excess),
    currency: rate.currency,
    service,
    unit: rate.unit,
    matchedRateId: rate.id,
  };
}

/**
 * Excess-time surcharge: minutes beyond `includedMinutes` are charged at
 * `excessRatePerMin`. Returns 0 when either threshold or rate is unset, or
 * when the duration is within the included window.
 */
function excessSurcharge(
  rate: { includedMinutes?: number | null; excessRatePerMin?: Prisma.Decimal | number | null },
  durationMinutes: number | null,
): number {
  if (durationMinutes == null || durationMinutes <= 0) return 0;
  const included = rate.includedMinutes ?? 0;
  const perMin = rate.excessRatePerMin != null ? Number(rate.excessRatePerMin) : 0;
  if (included <= 0 || perMin <= 0) return 0;
  if (durationMinutes <= included) return 0;
  return (durationMinutes - included) * perMin;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Merge a customer's default rate card with a site's own rates. The site
 * wins per service (an explicit site rate overrides the customer default);
 * services only the customer prices are inherited. Pure — mirrors the
 * officer-pay "specific beats default" rule in calculatePay.
 */
export function mergeRates(
  siteRates: RateWithExcess[],
  customerRates: RateWithExcess[],
): RateWithExcess[] {
  const byService = new Map<RateService, RateWithExcess>();
  for (const r of customerRates) byService.set(r.service, r);
  for (const r of siteRates) byService.set(r.service, r); // site overrides
  return Array.from(byService.values());
}

/**
 * Map an internal JobType / form type to the corresponding RateService.
 * Returned `null` means "this activity type isn't priced" (e.g. SURVEY).
 */
export function jobTypeToRateService(jobType: string): RateService | null {
  switch (jobType) {
    case "ALARM_RESPONSE":
      return "ALARM_RESPONSE";
    case "PATROL":
      return "PATROL";
    case "LOCK":
      return "LOCKUP";
    case "UNLOCK":
      return "UNLOCK";
    case "KEY_COLLECTION":
    case "KEY_DROPOFF":
      return "KEYHOLDING";
    case "VPI":
      return "VPI";
    case "ADHOC":
      return "ADHOC";
    case "STATIC_GUARDING_SHIFT":
    case "STATIC_GUARDING":
      return "STATIC_GUARDING";
    case "DOG_HANDLER_SHIFT":
    case "DOG_HANDLER":
      return "DOG_HANDLER";
    default:
      return null;
  }
}

export function durationMinutes(
  arrivedAt: Date | null,
  departedAt: Date | null,
): number | null {
  if (!arrivedAt || !departedAt) return null;
  const ms = departedAt.getTime() - arrivedAt.getTime();
  if (ms <= 0) return null;
  return Math.round(ms / 60000);
}

/**
 * Round a duration UP to the next whole 30-minute block. Shift pay is
 * calculated on 30-minute intervals (any part-block counts as a full half
 * hour), per the operating model. Returns null pass-through so callers can
 * chain off durationMinutes().
 *
 * e.g. 1 → 30, 30 → 30, 31 → 60, 431 (7h11m) → 450 (7h30m).
 */
export function roundUpToHalfHour(minutes: number | null): number | null {
  if (minutes == null) return null;
  if (minutes <= 0) return 0;
  return Math.ceil(minutes / 30) * 30;
}

// ── DB helpers ────────────────────────────────────────────────────────────

/**
 * Resolve the customer-facing rate for a site + service and apply
 * calculateBilling. The site's own rates take precedence; anything the site
 * doesn't price falls back to the customer's default rate card, then — at a
 * partner's site (Nexus) — the partner's standard rate (the rate most of its
 * sites have; lib/partnerStandardRates.ts). Convenience for the call sites in
 * /api/submissions and the job-creation actions.
 */
export async function billForSite(
  siteId: string,
  service: RateService,
  durationMinutes: number | null = null,
  db: Db = prisma,
): Promise<BillingResult> {
  const rateSelect = {
    id: true,
    service: true,
    amount: true,
    currency: true,
    unit: true,
    includedMinutes: true,
    excessRatePerMin: true,
  } as const;

  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { customerId: true, partnerId: true, rates: { select: rateSelect } },
  });
  if (!site) return { ok: false, reason: "no_rate", service };

  const customerRates = site.customerId
    ? await db.customerRate.findMany({
        where: { customerId: site.customerId },
        select: rateSelect,
      })
    : [];

  const own = mergeRates(site.rates, customerRates);
  // Only what neither the site nor its customer prices falls to the partner's
  // standard rate.
  const standard =
    site.partnerId && !own.some((r) => r.service === service)
      ? await partnerStandardRates(site.partnerId, db)
      : [];
  return calculateBilling(mergeRates(own, standard), service, durationMinutes);
}

/** Bill a partner's job that has no site, at the partner's standard rate. */
export async function billForPartner(
  partnerId: string,
  service: RateService,
  durationMinutes: number | null = null,
  db: Db = prisma,
): Promise<BillingResult> {
  return calculateBilling(await partnerStandardRates(partnerId, db), service, durationMinutes);
}

/**
 * Apply the result of calculateBilling to a PatrolVisit row. Idempotent —
 * recalculation is fine to re-run; we always overwrite the snapshot.
 */
/**
 * Accounting date — the day an activity's billing + pay is attributed to, and
 * therefore which month it lands in on finance + payroll. We anchor on the
 * SCHEDULED date (the rota), falling back to when the work actually finished
 * only when there's no schedule (e.g. a reactive alarm response). So a job /
 * patrol / shift scheduled for the 30th but finished on the 1st still counts
 * in the scheduled month. Callers pass the result into the apply* snapshots.
 */
export function jobAccountingDate(j: {
  scheduledFor: Date | null;
  completedAt: Date | null;
}): Date | null {
  return j.scheduledFor ?? j.completedAt ?? null;
}
export function visitAccountingDate(v: {
  scheduleDate: Date | null;
  scheduledAt: Date;
}): Date {
  return v.scheduleDate ?? v.scheduledAt;
}
export function shiftAccountingDate(s: { scheduledStartsAt: Date }): Date {
  return s.scheduledStartsAt;
}

export async function applyBillingToVisit(
  visitId: string,
  result: BillingResult,
  at: Date | null,
  db: Db = prisma,
): Promise<void> {
  if (!result.ok) {
    await db.patrolVisit.update({
      where: { id: visitId },
      data: {
        billedAmount: null,
        billedCurrency: null,
        billedAt: null,
        payRateUnit: null,
      },
    });
    return;
  }
  await db.patrolVisit.update({
    where: { id: visitId },
    data: {
      billedAmount: new Prisma.Decimal(result.amount),
      billedCurrency: result.currency,
      billedAt: at ?? new Date(),
      payRateUnit: result.unit,
    },
  });
}

export async function applyBillingToJob(
  jobId: string,
  result: BillingResult,
  at: Date | null,
): Promise<void> {
  if (!result.ok) {
    await prisma.job.update({
      where: { id: jobId },
      data: {
        billedAmount: null,
        billedCurrency: null,
        billedAt: null,
        payRateUnit: null,
      },
    });
    return;
  }
  await prisma.job.update({
    where: { id: jobId },
    data: {
      billedAmount: new Prisma.Decimal(result.amount),
      billedCurrency: result.currency,
      billedAt: at ?? new Date(),
      payRateUnit: result.unit,
    },
  });
}

/** Mirrors applyBillingToJob — writes the billing snapshot onto a Shift row. */
export async function applyBillingToShift(
  shiftId: string,
  result: BillingResult,
  at: Date | null,
): Promise<void> {
  if (!result.ok) {
    await prisma.shift.update({
      where: { id: shiftId },
      data: {
        billedAmount: null,
        billedCurrency: null,
        billedAt: null,
        payRateUnit: null,
      },
    });
    return;
  }
  await prisma.shift.update({
    where: { id: shiftId },
    data: {
      billedAmount: new Prisma.Decimal(result.amount),
      billedCurrency: result.currency,
      billedAt: at ?? new Date(),
      payRateUnit: result.unit,
    },
  });
}

// ── Officer pay ───────────────────────────────────────────────────────────

/**
 * Compute officer pay for one activity, using the OfficerRate rows already
 * loaded. Per-officer rates win over company defaults (officerId = null).
 * Same shape as calculateBilling so callers handle no_rate / duration_required
 * symmetrically.
 */
type PayRateRow = {
  id: string;
  officerId: string | null;
  service: RateService;
  amount: Prisma.Decimal | number;
  currency: string;
  unit: RateUnit;
  includedMinutes?: number | null;
  excessRatePerMin?: Prisma.Decimal | number | null;
};

export function calculatePay(
  rates: PayRateRow[],
  officerId: string,
  service: RateService,
  durationMinutes: number | null = null,
): BillingResult {
  const officerSpecific = rates.find(
    (r) => r.officerId === officerId && r.service === service,
  );
  const companyDefault = rates.find(
    (r) => r.officerId === null && r.service === service,
  );
  const rate = officerSpecific ?? companyDefault;
  if (!rate) return { ok: false, reason: "no_rate", service };

  if (rate.unit === "PER_HOUR") {
    if (durationMinutes == null || durationMinutes <= 0) {
      return { ok: false, reason: "duration_required", service };
    }
    const hours = durationMinutes / 60;
    return {
      ok: true,
      amount: round2(Number(rate.amount) * hours),
      currency: rate.currency,
      service,
      unit: rate.unit,
      matchedRateId: rate.id,
    };
  }

  const base = Number(rate.amount);
  const excess = excessSurcharge(rate, durationMinutes);
  return {
    ok: true,
    amount: round2(base + excess),
    currency: rate.currency,
    service,
    unit: rate.unit,
    matchedRateId: rate.id,
  };
}

/** Convenience: load all OfficerRates and resolve pay for one activity. */
export async function payForOfficer(
  officerId: string,
  service: RateService,
  durationMinutes: number | null = null,
  db: Db = prisma,
): Promise<BillingResult> {
  const rates = await db.officerRate.findMany({
    where: {
      service,
      OR: [{ officerId }, { officerId: null }],
    },
    select: {
      id: true,
      officerId: true,
      service: true,
      amount: true,
      currency: true,
      unit: true,
      includedMinutes: true,
      excessRatePerMin: true,
    },
  });
  return calculatePay(rates, officerId, service, durationMinutes);
}

export async function applyPayToVisit(
  visitId: string,
  result: BillingResult,
  at: Date | null,
  db: Db = prisma,
): Promise<void> {
  if (!result.ok) {
    await db.patrolVisit.update({
      where: { id: visitId },
      data: { paidAmount: null, paidCurrency: null, paidAt: null },
    });
    return;
  }
  await db.patrolVisit.update({
    where: { id: visitId },
    data: {
      paidAmount: new Prisma.Decimal(result.amount),
      paidCurrency: result.currency,
      paidAt: at ?? new Date(),
    },
  });
}

export async function applyPayToJob(
  jobId: string,
  result: BillingResult,
  at: Date | null,
): Promise<void> {
  if (!result.ok) {
    await prisma.job.update({
      where: { id: jobId },
      data: { paidAmount: null, paidCurrency: null, paidAt: null },
    });
    return;
  }
  await prisma.job.update({
    where: { id: jobId },
    data: {
      paidAmount: new Prisma.Decimal(result.amount),
      paidCurrency: result.currency,
      paidAt: at ?? new Date(),
    },
  });
}

/**
 * Snapshot billing + officer pay onto a Job that has just been completed,
 * filling only columns that are still null. Stamps billedAt/paidAt with the
 * job's ACCOUNTING date (scheduled date, else completion) so the amounts land
 * in the correct billing/payroll month even when this runs after the fact
 * (approval lag, back-fill) or the job finished in a later month than it was
 * scheduled. Officer pay is written only for internally-attended jobs —
 * partner-handled jobs carry their cost separately.
 *
 * This closes the gap where an officer completes a Job via /submit (which
 * only snapshotted patrol visits) or an admin approves it — previously those
 * jobs kept paidAmount = null and silently dropped out of payroll.
 */
export async function snapshotJobFinanceIfNeeded(jobId: string): Promise<void> {
  await fillJobFinance(jobId);
}

/** What a finance snapshot filled in: the bill, the officer's pay, both or
 *  neither (they were already set, or no rate applies). */
export type FinanceFilled = { billed: boolean; paid: boolean };

/**
 * snapshotJobFinanceIfNeeded on a given database client — e.g. inside the
 * transaction that completes the job, so the job is never left done but
 * unbilled — saying what it filled in.
 */
export async function fillJobFinance(
  jobId: string,
  db: Db = prisma,
  /** pay: false fills only the bill (the nightly catch-up never touches payroll). */
  opts: { pay?: boolean } = {},
): Promise<FinanceFilled> {
  const filled: FinanceFilled = { billed: false, paid: false };
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      siteId: true,
      type: true,
      assignedToUserId: true,
      handledByPartnerId: true,
      partnerId: true,
      scheduledFor: true,
      startedAt: true,
      completedAt: true,
      billedAmount: true,
      paidAmount: true,
    },
  });
  // A partner's job with no site matched (Nexus) still bills, at the
  // partner's standard rate.
  if (!job || !job.completedAt || (!job.siteId && !job.partnerId)) return filled;
  const rateService = jobTypeToRateService(job.type);
  if (!rateService) return filled;
  const duration = durationMinutes(job.startedAt, job.completedAt);
  const at = jobAccountingDate(job) ?? new Date();

  if (job.billedAmount == null) {
    const bill = job.siteId
      ? await billForSite(job.siteId, rateService, duration, db)
      : await billForPartner(job.partnerId!, rateService, duration, db);
    if (bill.ok) {
      await db.job.update({
        where: { id: jobId },
        data: {
          billedAmount: new Prisma.Decimal(bill.amount),
          billedCurrency: bill.currency,
          billedAt: at,
          payRateUnit: bill.unit,
        },
      });
      filled.billed = true;
    }
  }

  if (
    opts.pay !== false &&
    job.assignedToUserId &&
    !job.handledByPartnerId &&
    job.paidAmount == null
  ) {
    const pay = await payForOfficer(job.assignedToUserId, rateService, duration, db);
    if (pay.ok) {
      await db.job.update({
        where: { id: jobId },
        data: {
          paidAmount: new Prisma.Decimal(pay.amount),
          paidCurrency: pay.currency,
          paidAt: at,
        },
      });
      filled.paid = true;
    }
  }
  return filled;
}

/**
 * The PatrolVisit counterpart of snapshotJobFinanceIfNeeded: billing + officer
 * pay onto a completed visit, filling only columns that are still null, at the
 * visit's accounting date (the scheduled night). For visits completed outside
 * the officer's own report — e.g. a Nexus import marking it done — so finance
 * treats them like one the office closed for the officer. Officer pay only
 * for our own officers (not a partner-handled visit).
 */
export async function snapshotVisitFinanceIfNeeded(visitId: string): Promise<void> {
  await fillVisitFinance(visitId);
}

/** snapshotVisitFinanceIfNeeded on a given database client (e.g. inside the
 *  transaction that completes the visit), saying what it filled in. */
export async function fillVisitFinance(
  visitId: string,
  db: Db = prisma,
  /** pay: false fills only the bill (the nightly catch-up never touches payroll). */
  opts: { pay?: boolean } = {},
): Promise<FinanceFilled> {
  const filled: FinanceFilled = { billed: false, paid: false };
  const v = await db.patrolVisit.findUnique({
    where: { id: visitId },
    select: {
      id: true,
      siteId: true,
      status: true,
      officerId: true,
      handledByPartnerId: true,
      arrivedAt: true,
      departedAt: true,
      scheduledAt: true,
      scheduleDate: true,
      billedAmount: true,
      paidAmount: true,
      patrolSchedule: { select: { kind: true } },
    },
  });
  if (!v || v.status !== "COMPLETED") return filled;
  const service = jobTypeToRateService(v.patrolSchedule?.kind === "VPI" ? "VPI" : "PATROL");
  if (!service) return filled;
  const duration = durationMinutes(v.arrivedAt, v.departedAt);
  const at = visitAccountingDate(v);
  if (v.billedAmount == null) {
    const bill = await billForSite(v.siteId, service, duration, db);
    if (bill.ok) {
      await applyBillingToVisit(v.id, bill, at, db);
      filled.billed = true;
    }
  }
  if (opts.pay !== false && v.officerId && !v.handledByPartnerId && v.paidAmount == null) {
    const pay = await payForOfficer(v.officerId, service, duration, db);
    if (pay.ok) {
      await applyPayToVisit(v.id, pay, at, db);
      filled.paid = true;
    }
  }
  return filled;
}

/**
 * Job types that stand for other work which bills itself — a static guarding
 * or dog handling shift (the Shift is billed). Like a job tied to a patrol
 * visit (Job.patrolVisitId, billed on the visit), they never get a bill of
 * their own from the automatic paths: it would count the work twice.
 */
export const BILLED_ELSEWHERE_JOB_TYPES = ["STATIC_GUARDING_SHIFT", "DOG_HANDLER_SHIFT"] as const;

/**
 * Bill — and pay, where one of our officers is on it — work a partner robot
 * (the Nexus and Keyholding imports) has just recorded, the way finishing it
 * in the app would: only what's still empty (fillJobFinance /
 * fillVisitFinance), so a re-run never bills twice and nothing a person set is
 * changed. Work that isn't done yet, or has no site, is left; so is a job
 * flagged as a possible duplicate (its twin may already be billed — the office
 * decides). Nexus pays us at its site rates (SiteRate, from the daily Nexus
 * site sync); Keyholding at the site's or its customer card's.
 *
 * Never throws: a failure is logged by code only, and the nightly catch-up
 * (billingCatchUp.ts) tries again.
 */
export async function fillImportedFinance(
  kind: "job" | "visit",
  id: string,
  db: Db = prisma,
): Promise<FinanceFilled> {
  const none: FinanceFilled = { billed: false, paid: false };
  try {
    if (kind === "visit") return await fillVisitFinance(id, db);
    const job = await db.job.findUnique({
      where: { id },
      select: { status: true, possibleDuplicate: true, type: true, patrolVisitId: true },
    });
    if (!job || job.status === "CANCELLED" || job.possibleDuplicate) return none;
    if (job.patrolVisitId || (BILLED_ELSEWHERE_JOB_TYPES as readonly string[]).includes(job.type)) return none;
    return await fillJobFinance(id, db);
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error("Partner import billing failed:", typeof code === "string" ? code : e instanceof Error ? e.name : "error");
    return none;
  }
}

/** Mirrors applyPayToJob — writes the officer-pay snapshot onto a Shift. */
export async function applyPayToShift(
  shiftId: string,
  result: BillingResult,
  at: Date | null,
): Promise<void> {
  if (!result.ok) {
    await prisma.shift.update({
      where: { id: shiftId },
      data: { paidAmount: null, paidCurrency: null, paidAt: null },
    });
    return;
  }
  await prisma.shift.update({
    where: { id: shiftId },
    data: {
      paidAmount: new Prisma.Decimal(result.amount),
      paidCurrency: result.currency,
      paidAt: at ?? new Date(),
    },
  });
}
