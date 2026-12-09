/**
 * Static shifts and callouts added automatically — by the 9am static-shift
 * check (lib/staticShiftCheck.ts, shifts only) or the Claude connector (scope
 * `activity:add`, on an admin's say-so) — the owner's choice, Dec 2026. They
 * are made the way the office makes them in the app, with these differences:
 *
 *  - Marked `autoAddedBy` ("shift-check" / "claude"): highlighted
 *    "Auto-added — check it" in the activities log, Dispatch, Shifts and on
 *    the shift / job page until someone presses "Looks right"
 *    (`autoAddedCheckedAt`) — or, for a shift, records it by hand, which
 *    replaces it (replaceAutoAddedShift).
 *  - Nobody is notified: no texts, Telegram or alarm alerts.
 *  - Guarded against doubles: a shift that overlaps another at the site, or a
 *    callout like one already on the system (findDuplicateJobWarnings), is
 *    refused unless the admin confirms it's a different one.
 *  - Every add writes a history line with the admin's id and the reason.
 *
 * A shift that has ended is recorded as done, like "Record a completed
 * shift": the times typed are the times worked, and it's billed and its
 * officer paid. A callout that's done is recorded like "Record a callout"
 * (billed, officer paid); one still to do is left Open / Assigned.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { diffFields, logActivity } from "@/lib/audit";
import {
  applyBillingToShift,
  applyPayToShift,
  billForSite,
  durationMinutes,
  fillJobFinance,
  jobTypeToRateService,
  payForOfficer,
} from "@/lib/billing";
import { findDuplicateJobWarnings } from "@/lib/duplicateCheck";
import { formatDateTime } from "@/lib/dates";
import { CALLOUT_JOB_TYPES, CALLOUT_SOURCES } from "@/lib/dispatcherCallout";

import { AUTO_ADDED_BY_CHECK, AUTO_ADDED_BY_CLAUDE, autoAddedByText, type AutoAddedBy } from "@/lib/autoAddedBy";
export { AUTO_ADDED_BY_CHECK, AUTO_ADDED_BY_CLAUDE, autoAddedByText, type AutoAddedBy };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How far back / ahead Claude may add work. */
export const ADD_BACK_DAYS = 31;
export const ADD_AHEAD_DAYS = 31;
/** Longest shift Claude may add. */
export const MAX_SHIFT_HOURS = 24;

export type CalloutType = (typeof CALLOUT_JOB_TYPES)[number];
export type CalloutSource = (typeof CALLOUT_SOURCES)[number];

type Fail = { ok: false; error: string };

async function activeOfficer(officerId: string | null): Promise<{ id: string; name: string; phone: string | null } | null | Fail> {
  if (!officerId) return null;
  const u = await prisma.user.findUnique({
    where: { id: officerId },
    select: { id: true, name: true, role: true, active: true, phone: true },
  });
  if (!u || u.role !== "OFFICER") return { ok: false, error: "That isn't one of our officers." };
  if (!u.active) return { ok: false, error: `${u.name} is no longer active.` };
  return { id: u.id, name: u.name, phone: u.phone };
}

async function activeSite(siteId: string): Promise<{ id: string; name: string; customerId: string | null; partnerId: string | null } | Fail> {
  const s = await prisma.site.findUnique({
    where: { id: siteId },
    select: { id: true, name: true, active: true, customerId: true, partnerId: true },
  });
  if (!s) return { ok: false, error: "There's no such site." };
  if (!s.active) return { ok: false, error: `${s.name} is switched off.` };
  return { id: s.id, name: s.name, customerId: s.customerId, partnerId: s.partnerId };
}

const isFail = (x: unknown): x is Fail => typeof x === "object" && x !== null && (x as Fail).ok === false;

function inRange(at: Date, now: Date): string | null {
  if (at.getTime() < now.getTime() - ADD_BACK_DAYS * DAY_MS) return `That's more than ${ADD_BACK_DAYS} days ago — add it in the app.`;
  if (at.getTime() > now.getTime() + ADD_AHEAD_DAYS * DAY_MS) return `That's more than ${ADD_AHEAD_DAYS} days ahead.`;
  return null;
}

// ── Static shifts ─────────────────────────────────────────────────────────

export type AddShiftResult =
  | {
      ok: true;
      id: string;
      siteName: string;
      officerName: string | null;
      start: Date;
      end: Date;
      billed: boolean;
      paid: boolean;
    }
  | Fail;

/** Another shift at the site overlapping [start, end), whatever its status
 *  (a planned one marked missed may be the same shift, worked). */
export async function overlappingShift(siteId: string, start: Date, end: Date) {
  return prisma.shift.findFirst({
    where: {
      siteId,
      scheduledStartsAt: { lt: end },
      scheduledEndsAt: { gt: start },
    },
    select: {
      id: true,
      status: true,
      scheduledStartsAt: true,
      scheduledEndsAt: true,
      officer: { select: { name: true } },
    },
    orderBy: { scheduledStartsAt: "asc" },
  });
}

/**
 * Record a static guarding / dog handling shift that has ended, as "Record a
 * completed shift" does: worked from `start` to `end`, billed and its officer
 * paid. Shifts still to come aren't added here: an officer who doesn't start a
 * planned shift on the duty page gets a no-show alert, so the office plans
 * those in the app.
 */
export async function addStaticShift(input: {
  siteId: string;
  type: "STATIC_GUARDING" | "DOG_HANDLER";
  start: Date;
  end: Date;
  officerId: string | null;
  /** Who's adding it: Claude (the default) or the 9am check. */
  by?: AutoAddedBy;
  /** The admin Claude acts for; null for the 9am check. */
  byUserId: string | null;
  reason: string;
  notes?: string | null;
  /** The admin confirmed it's alongside a shift already there. */
  alongsideExisting?: boolean;
  now?: Date;
}): Promise<AddShiftResult> {
  const by = input.by ?? AUTO_ADDED_BY_CLAUDE;
  const now = input.now ?? new Date();
  const { start, end } = input;
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return { ok: false, error: "Give the start and end as dates and times." };
  if (end.getTime() <= start.getTime()) return { ok: false, error: "The end must be after the start." };
  if (end.getTime() - start.getTime() > MAX_SHIFT_HOURS * HOUR_MS) return { ok: false, error: `A shift can't be longer than ${MAX_SHIFT_HOURS} hours.` };
  if (end.getTime() > now.getTime()) {
    return {
      ok: false,
      error: "That shift hasn't ended yet. Shifts are only added once they're over; plan future shifts in the app.",
    };
  }
  const tooFar = inRange(start, now);
  if (tooFar) return { ok: false, error: tooFar };

  const site = await activeSite(input.siteId);
  if (isFail(site)) return site;
  const officer = await activeOfficer(input.officerId);
  if (isFail(officer)) return officer;

  if (!input.alongsideExisting) {
    const other = await overlappingShift(site.id, start, end);
    if (other) {
      return {
        ok: false,
        error: `There's already a shift at ${site.name} then (${other.id}, ${other.status.toLowerCase().replace("_", " ")}${other.officer ? `, ${other.officer.name}` : ""}). Change that one in the app if it's the same shift; if this is a second one alongside it, say so.`,
      };
    }
  }

  const reason = input.reason.replace(/\s+/g, " ").trim().slice(0, 300);
  const created = await prisma.shift.create({
    data: {
      siteId: site.id,
      type: input.type,
      officerId: officer?.id ?? null,
      scheduledStartsAt: start,
      scheduledEndsAt: end,
      actualStartedAt: start,
      actualEndedAt: end,
      status: "COMPLETED",
      // An after-the-fact shift: no check-in chasing.
      checkIntervalMin: 0,
      graceMinutes: 0,
      notes: input.notes?.trim().slice(0, 2000) || null,
      autoAddedBy: by,
    },
    select: { id: true },
  });

  // As "Record a completed shift": billed on the time worked, the officer
  // paid, at the shift's start.
  let billed = false;
  let paid = false;
  const service = jobTypeToRateService(input.type);
  if (service) {
    const minutes = durationMinutes(start, end);
    const bill = await billForSite(site.id, service, minutes);
    await applyBillingToShift(created.id, bill, start);
    billed = bill.ok;
    if (officer) {
      const pay = await payForOfficer(officer.id, service, minutes);
      await applyPayToShift(created.id, pay, start);
      paid = pay.ok;
    }
  }

  await logActivity({
    entity: "Shift",
    entityId: created.id,
    action: by === AUTO_ADDED_BY_CHECK ? "added_by_check" : "added_by_claude",
    userId: input.byUserId,
    diff: reason ? { reason } : null,
  });

  return { ok: true, id: created.id, siteName: site.name, officerName: officer?.name ?? null, start, end, billed, paid };
}

/** An automatically added shift nobody has checked yet at the site,
 *  overlapping [start, end) — what a person's own record of it replaces. */
export async function autoAddedShiftAt(siteId: string, start: Date, end: Date) {
  return prisma.shift.findFirst({
    where: {
      siteId,
      autoAddedBy: { not: null },
      autoAddedCheckedAt: null,
      scheduledStartsAt: { lt: end },
      scheduledEndsAt: { gt: start },
    },
    orderBy: { scheduledStartsAt: "asc" },
    select: { id: true },
  });
}

/**
 * A person recorded by hand a shift that was added automatically: their
 * record replaces it rather than standing beside it (nothing billed twice).
 * The same row, so the FastField rounds on it stay (the robot's shift check
 * moves any that no longer fit), with the person's times, type, officer or
 * partner and notes (the added notes stay when they typed none), billed and
 * paid again like "Record a completed shift", and marked checked. A history
 * line says what changed.
 */
export async function replaceAutoAddedShift(input: {
  id: string;
  type: "STATIC_GUARDING" | "DOG_HANDLER";
  officerId: string | null;
  handledByPartnerId: string | null;
  start: Date;
  end: Date;
  notes: string | null;
  byUserId: string;
}): Promise<void> {
  const { id, start, end } = input;
  const before = await prisma.shift.findUniqueOrThrow({
    where: { id },
    select: {
      siteId: true,
      type: true,
      officerId: true,
      handledByPartnerId: true,
      scheduledStartsAt: true,
      scheduledEndsAt: true,
      notes: true,
      autoAddedBy: true,
    },
  });
  const notes = input.notes?.trim() || before.notes;
  await prisma.shift.update({
    where: { id },
    data: {
      type: input.type,
      officerId: input.officerId,
      handledByPartnerId: input.handledByPartnerId,
      scheduledStartsAt: start,
      scheduledEndsAt: end,
      actualStartedAt: start,
      actualEndedAt: end,
      status: "COMPLETED",
      checkIntervalMin: 0,
      graceMinutes: 0,
      notes,
      autoAddedCheckedAt: new Date(),
    },
  });
  const service = jobTypeToRateService(input.type);
  if (service) {
    const minutes = durationMinutes(start, end);
    await applyBillingToShift(id, await billForSite(before.siteId, service, minutes), start);
    if (input.officerId) {
      await applyPayToShift(id, await payForOfficer(input.officerId, service, minutes), start);
    } else {
      // A partner's shift: no officer pay (the partner's charge is entered on
      // their portal).
      await prisma.shift.update({ where: { id }, data: { paidAmount: null, paidCurrency: null, paidAt: null } });
    }
  }
  // The history line in words: names and UK times, not ids.
  const ids = [before.officerId, input.officerId].filter((x): x is string => !!x);
  const pids = [before.handledByPartnerId, input.handledByPartnerId].filter((x): x is string => !!x);
  const [people, partners] = await Promise.all([
    ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [],
    pids.length ? prisma.partner.findMany({ where: { id: { in: pids } }, select: { id: true, name: true } }) : [],
  ]);
  const nameOf = (list: { id: string; name: string }[], id: string | null) => (id ? (list.find((x) => x.id === id)?.name ?? id) : null);
  const words = (x: { type: string; officerId: string | null; handledByPartnerId: string | null; start: Date; end: Date; notes: string | null }) => ({
    type: x.type,
    officer: nameOf(people, x.officerId),
    partner: nameOf(partners, x.handledByPartnerId),
    start: formatDateTime(x.start),
    end: formatDateTime(x.end),
    notes: x.notes,
  });
  await logActivity({
    entity: "Shift",
    entityId: id,
    action: "auto_added_replaced",
    userId: input.byUserId,
    diff: {
      added: { from: `auto-added by ${autoAddedByText(before.autoAddedBy ?? "")}`, to: "recorded by hand" },
      ...diffFields(
        words({ ...before, start: before.scheduledStartsAt, end: before.scheduledEndsAt }),
        words({ ...input, notes }),
      ),
    },
  });
}

// ── Callouts ──────────────────────────────────────────────────────────────

export type AddCalloutResult =
  | { ok: true; id: string; siteName: string; officerName: string | null; status: string; billed: boolean; paid: boolean }
  | { ok: false; error: string; similar?: string[] };

/**
 * Add a callout (alarm response, lock-up, unlock, patrol, VPI, ad hoc). Done:
 * recorded like "Record a callout" — attended from `startedAt` to
 * `completedAt`, billed and its officer paid. Not done: left Open (or Assigned
 * to the officer) for `startedAt`, with no alerts sent.
 */
export async function addCallout(input: {
  siteId: string;
  type: CalloutType;
  typeLabel?: string | null;
  source?: CalloutSource | null;
  startedAt: Date;
  completedAt?: Date | null;
  done: boolean;
  officerId: string | null;
  notes?: string | null;
  byUserId: string;
  reason: string;
  /** The admin confirmed it isn't the similar one already on the system. */
  evenIfSimilar?: boolean;
  now?: Date;
}): Promise<AddCalloutResult> {
  const now = input.now ?? new Date();
  if (!(CALLOUT_JOB_TYPES as readonly string[]).includes(input.type)) return { ok: false, error: "That isn't a callout type." };
  const startedAt = input.startedAt;
  if (!Number.isFinite(startedAt.getTime())) return { ok: false, error: "Give the time as a date and time." };
  const completedAt = input.done ? (input.completedAt ?? startedAt) : null;
  if (completedAt && completedAt.getTime() < startedAt.getTime()) return { ok: false, error: "It can't finish before it started." };
  if (input.done && completedAt!.getTime() > now.getTime() + 5 * 60_000) return { ok: false, error: "A callout that's done can't finish in the future." };
  const tooFar = inRange(startedAt, now);
  if (tooFar) return { ok: false, error: tooFar };

  const site = await activeSite(input.siteId);
  if (isFail(site)) return site;
  const officer = await activeOfficer(input.officerId);
  if (isFail(officer)) return officer;

  if (!input.evenIfSimilar) {
    const similar = await findDuplicateJobWarnings({ siteId: site.id, type: input.type, at: startedAt });
    if (similar.length) {
      return {
        ok: false,
        error: `There's already something like it at ${site.name}. If it's a different one, say so.`,
        similar,
      };
    }
  }

  const reason = input.reason.replace(/\s+/g, " ").trim().slice(0, 300);
  const source = input.source ?? (input.type === "ALARM_RESPONSE" ? "ALARM" : "AD_HOC");
  const job = await prisma.job.create({
    data: {
      type: input.type,
      typeLabel: input.typeLabel?.trim() || null,
      source,
      status: input.done ? "APPROVED" : officer ? "ASSIGNED" : "OPEN",
      siteId: site.id,
      customerId: site.customerId,
      partnerId: site.partnerId,
      responderType: "INTERNAL_OFFICER",
      assignedToUserId: officer?.id ?? null,
      ...(input.done ? { startedAt, completedAt } : { scheduledFor: startedAt }),
      notes: input.notes?.trim() || null,
      recordedByUserId: input.byUserId,
      autoAddedBy: AUTO_ADDED_BY_CLAUDE,
    },
    select: { id: true, status: true },
  });

  // Done: billed and the officer paid, as "Record a callout" (accounting date
  // = when it was done).
  const filled = input.done ? await fillJobFinance(job.id) : { billed: false, paid: false };

  await logActivity({
    entity: "Job",
    entityId: job.id,
    action: "added_by_claude",
    userId: input.byUserId,
    diff: reason ? { reason } : null,
  });

  return {
    ok: true,
    id: job.id,
    siteName: site.name,
    officerName: officer?.name ?? null,
    status: job.status,
    billed: filled.billed,
    paid: filled.paid,
  };
}

// ── Checked ───────────────────────────────────────────────────────────────

/** "Looks right": stop highlighting a shift or callout added automatically. */
export async function markAutoAddedChecked(
  kind: "job" | "shift",
  id: string,
  byUserId: string,
): Promise<{ ok: true } | Fail> {
  const row =
    kind === "job"
      ? await prisma.job.findUnique({ where: { id }, select: { autoAddedBy: true, autoAddedCheckedAt: true } })
      : await prisma.shift.findUnique({ where: { id }, select: { autoAddedBy: true, autoAddedCheckedAt: true } });
  if (!row) return { ok: false, error: "There's nothing with that id." };
  if (!row.autoAddedBy) return { ok: false, error: "That wasn't added automatically." };
  if (row.autoAddedCheckedAt) return { ok: true };
  const data = { autoAddedCheckedAt: new Date() };
  if (kind === "job") await prisma.job.update({ where: { id }, data });
  else await prisma.shift.update({ where: { id }, data });
  await logActivity({
    entity: kind === "job" ? "Job" : "Shift",
    entityId: id,
    action: "auto_added_checked",
    userId: byUserId,
  });
  return { ok: true };
}

/** Exported for tests. */
export const _internal = { inRange };
void Prisma;
