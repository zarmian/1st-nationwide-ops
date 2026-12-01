import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/audit";
import {
  durationMinutes,
  jobAccountingDate,
  jobTypeToRateService,
  payForOfficer,
  shiftAccountingDate,
  visitAccountingDate,
} from "@/lib/billing";

/**
 * Who did a job, patrol visit or shift — changing it. The Claude connector's
 * set_activity_officer (scope `activity:officer`), the daily check (filling in
 * callouts with no officer, and "Change to …" on its page) all come through
 * setActivityOfficer, so pay and history stay right however it's done:
 *
 *  - Only our own officers — active, role OFFICER — can be set: never office
 *    staff, and never on work a partner handled (their officer did it).
 *  - Cancelled work isn't changed.
 *  - When the work is done, the officer's pay for it is worked out again for
 *    the new officer (their own rate, else the company default, as when it was
 *    completed); taking the officer off clears it. The customer's bill isn't
 *    touched.
 *  - Every change writes a history line (ActivityLog `officer_changed`): from,
 *    to, how (claude / daily_check / office) and the reason — ids and short
 *    text only.
 *  - `expectCurrent`: change only if the officer is still the one the caller
 *    saw (null = none), so a person's change in the meantime is never
 *    overwritten.
 */

export type ActivityKind = "job" | "visit" | "shift";
export type OfficerChangeSource = "claude" | "daily_check" | "office";

type Person = { id: string; name: string };

export type SetOfficerResult =
  | {
      ok: true;
      changed: boolean;
      kind: ActivityKind;
      id: string;
      siteName: string | null;
      from: Person | null;
      to: Person | null;
      /** The officer's pay for it was worked out again (it's done). */
      payRecalculated: boolean;
    }
  | { ok: false; error: string };

export const ENTITY: Record<ActivityKind, string> = { job: "Job", visit: "PatrolVisit", shift: "Shift" };

type Current = {
  status: string;
  officerId: string | null;
  partnerHandled: boolean;
  done: boolean;
  siteName: string | null;
};

async function current(tx: Prisma.TransactionClient, kind: ActivityKind, id: string): Promise<Current | null> {
  if (kind === "job") {
    const j = await tx.job.findUnique({
      where: { id },
      select: {
        status: true,
        assignedToUserId: true,
        handledByPartnerId: true,
        completedAt: true,
        site: { select: { name: true } },
      },
    });
    return j
      ? {
          status: j.status,
          officerId: j.assignedToUserId,
          partnerHandled: j.handledByPartnerId != null,
          done: j.completedAt != null,
          siteName: j.site?.name ?? null,
        }
      : null;
  }
  if (kind === "visit") {
    const v = await tx.patrolVisit.findUnique({
      where: { id },
      select: { status: true, officerId: true, handledByPartnerId: true, site: { select: { name: true } } },
    });
    return v
      ? {
          status: v.status,
          officerId: v.officerId,
          partnerHandled: v.handledByPartnerId != null,
          done: v.status === "COMPLETED",
          siteName: v.site.name,
        }
      : null;
  }
  const s = await tx.shift.findUnique({
    where: { id },
    select: { status: true, officerId: true, handledByPartnerId: true, site: { select: { name: true } } },
  });
  return s
    ? {
        status: s.status,
        officerId: s.officerId,
        partnerHandled: s.handledByPartnerId != null,
        done: s.status === "COMPLETED",
        siteName: s.site.name,
      }
    : null;
}

/**
 * The officer's pay for done work, worked out the way completing it does:
 * the same service, minutes and accounting date (jobs: fillJobFinance; visits:
 * fillVisitFinance; shifts: the 30-minute-rounded payable minutes when the
 * officer ended it on duty, else the time it ran). Only the pay — never the
 * customer's bill. null when no rate applies.
 */
async function payFor(
  tx: Prisma.TransactionClient,
  kind: ActivityKind,
  id: string,
  officerId: string,
): Promise<{ paidAmount: Prisma.Decimal; paidCurrency: string; paidAt: Date } | null> {
  let service: ReturnType<typeof jobTypeToRateService> = null;
  let minutes: number | null = null;
  let at: Date | null = null;
  if (kind === "job") {
    const j = await tx.job.findUnique({
      where: { id },
      select: { type: true, startedAt: true, completedAt: true, scheduledFor: true },
    });
    if (!j) return null;
    service = jobTypeToRateService(j.type);
    minutes = durationMinutes(j.startedAt, j.completedAt);
    at = jobAccountingDate(j);
  } else if (kind === "visit") {
    const v = await tx.patrolVisit.findUnique({
      where: { id },
      select: {
        arrivedAt: true,
        departedAt: true,
        scheduleDate: true,
        scheduledAt: true,
        patrolSchedule: { select: { kind: true } },
      },
    });
    if (!v) return null;
    service = jobTypeToRateService(v.patrolSchedule?.kind === "VPI" ? "VPI" : "PATROL");
    minutes = durationMinutes(v.arrivedAt, v.departedAt);
    at = visitAccountingDate(v);
  } else {
    const s = await tx.shift.findUnique({
      where: { id },
      select: {
        type: true,
        actualStartedAt: true,
        actualEndedAt: true,
        payableMinutes: true,
        scheduledStartsAt: true,
      },
    });
    if (!s) return null;
    service = jobTypeToRateService(s.type);
    minutes = s.payableMinutes ?? durationMinutes(s.actualStartedAt, s.actualEndedAt);
    at = shiftAccountingDate(s);
  }
  if (!service) return null;
  const pay = await payForOfficer(officerId, service, minutes, tx);
  if (!pay.ok) return null;
  return { paidAmount: new Prisma.Decimal(pay.amount), paidCurrency: pay.currency, paidAt: at ?? new Date() };
}

/** Set the officer and, when the work is done, their pay for it again. */
async function write(
  tx: Prisma.TransactionClient,
  kind: ActivityKind,
  id: string,
  officerId: string | null,
  status: string,
  done: boolean,
): Promise<void> {
  // Done work: the new officer's pay, or none (nobody on it / no rate).
  const pay = done
    ? (officerId ? await payFor(tx, kind, id, officerId) : null) ?? {
        paidAmount: null,
        paidCurrency: null,
        paidAt: null,
      }
    : {};
  if (kind === "job") {
    // Like reassigning in Dispatch: only work not yet started moves between
    // Open and Assigned.
    const preStart = status === "OPEN" || status === "ASSIGNED";
    await tx.job.update({
      where: { id },
      data: {
        assignedToUserId: officerId,
        ...(preStart ? { status: officerId ? "ASSIGNED" : "OPEN" } : {}),
        ...pay,
      },
    });
  } else if (kind === "visit") {
    await tx.patrolVisit.update({ where: { id }, data: { officerId, ...pay } });
  } else {
    await tx.shift.update({ where: { id }, data: { officerId, ...pay } });
  }
}

export async function setActivityOfficer(input: {
  kind: ActivityKind;
  id: string;
  /** The officer who did it, or null for nobody. */
  officerId: string | null;
  /** The person making the change (null for the daily check itself). */
  byUserId: string | null;
  source: OfficerChangeSource;
  reason: string;
  /** Change only while the officer is still this one (null = none). */
  expectCurrent?: string | null;
}): Promise<SetOfficerResult> {
  const { kind, id, officerId, source } = input;
  const reason = input.reason.replace(/\s+/g, " ").trim().slice(0, 300);

  let to: Person | null = null;
  if (officerId) {
    const u = await prisma.user.findUnique({
      where: { id: officerId },
      select: { id: true, name: true, role: true, active: true },
    });
    if (!u || u.role !== "OFFICER") return { ok: false, error: "That isn't one of our officers." };
    if (!u.active) return { ok: false, error: `${u.name} is no longer active.` };
    to = { id: u.id, name: u.name };
  }

  const res = await prisma.$transaction(async (tx) => {
    const cur = await current(tx, kind, id);
    if (!cur) return { ok: false as const, error: "There's nothing with that id." };
    if (cur.status === "CANCELLED") return { ok: false as const, error: "It was cancelled, so it isn't changed." };
    if (cur.partnerHandled) {
      return { ok: false as const, error: "A partner handled it — their officer did it, so it isn't changed here." };
    }
    if (input.expectCurrent !== undefined && cur.officerId !== input.expectCurrent) {
      return { ok: false as const, error: "Someone changed its officer meanwhile, so it was left as it is now." };
    }
    if (cur.officerId === officerId) {
      return { ok: true as const, changed: false, cur };
    }
    await write(tx, kind, id, officerId, cur.status, cur.done);
    // The history line is saved with the change, or neither is.
    await logActivity({
      entity: ENTITY[kind],
      entityId: id,
      action: "officer_changed",
      userId: input.byUserId,
      diff: {
        from: cur.officerId,
        to: officerId,
        via: source,
        ...(reason ? { reason } : {}),
        ...(cur.done ? { payRecalculated: true } : {}),
      },
      client: tx,
    });
    return { ok: true as const, changed: true, cur };
  });
  if (!res.ok) return res;

  const fromId = res.cur.officerId;
  const from = fromId
    ? await prisma.user
        .findUnique({ where: { id: fromId }, select: { id: true, name: true } })
        .then((u) => u ?? { id: fromId, name: "(an officer no longer listed)" })
    : null;

  return {
    ok: true,
    changed: res.changed,
    kind,
    id,
    siteName: res.cur.siteName,
    from,
    to,
    payRecalculated: res.changed && res.cur.done,
  };
}
