/**
 * Static guarding nights that FastField rounds show were worked but nobody
 * recorded — found for the 9am static-shift check (runStaticShiftCheck, the
 * owner's request, Dec 2026), which adds them, and for the Claude connector's
 * review_static_shifts.
 *
 * How the office records static guarding (learned from Oct–Dec 2026): each
 * night is entered after the event as one completed shift per site, at the
 * site's fixed times for that weekday (London Shurgard: weekdays 18:00–09:00,
 * Saturday 16:00–10:00, Sunday 15:00–09:00), mostly on the company's own
 * officer account; guarding comes in runs after incidents. The guard files a
 * round on the patrol form about every hour and a half. So the sure sign of a
 * missing shift is the guard's rounds waiting with no shift — not the weekly
 * pattern alone (a run that has ended would look "missing").
 *
 * The evidence: rounds — reports on a patrol form (or one set to report
 * static / dog-handler shifts) set to On, waiting at a site (not taken off an
 * activity), with a typed time that no shift there covers (30 minutes either
 * side, the robot's rule). A report that says it's another kind of visit (a
 * lock-up, an alarm) isn't a round. Rounds 5+ hours apart are different
 * nights.
 *
 * The shift for a night: the site's usual one for that weekday, else the
 * client's usual one (at its other sites) for that weekday, else the site's
 * usual one on any day — the first of those that covers at least half the
 * night's rounds, starting on the day of its first round or the day before —
 * stretched to cover them all, and fitted around a shift already recorded
 * just before or after (a site with day and night shifts). With none, from
 * the first round to the last, 30 minutes either side, to the half hour. "Usual" is learned from shifts a
 * person recorded (or checked), never from ones added automatically that
 * nobody has checked. The officer is the one usually on the site's shifts
 * (mostly the company account), else the company account; the guard names
 * typed on the rounds go in the notes.
 *
 * The 9am check adds a night only when it's sure: the site has had a static
 * shift a person recorded in the last 90 days, the night has at least 3
 * rounds, the shift is over, it's 24 hours or less and it overlaps no shift
 * at the site. Everything else is listed on Admin → Daily check for a person.
 * A person who records the shift by hand later replaces the one it added
 * (lib/autoAdd.ts replaceAutoAddedShift), so nothing is billed twice.
 */
import { prisma } from "@/lib/db";
import { extractFacts, reportSpan, type FastFieldAnswer } from "@/lib/fastfield";
import { formatDateTime, formatTime, ukDayString, ukWallClockToUtc } from "@/lib/dates";
import { isCompanyAccount } from "@/lib/calloutOfficers";
import { addStaticShift, AUTO_ADDED_BY_CHECK } from "@/lib/autoAdd";
import { LOOKBACK_DAYS, ukMoment, type PastShift } from "@/lib/staticShiftPattern";

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
/** A round is covered by a shift within this of its times (the robot's rule). */
const SLACK_MS = 30 * MIN_MS;
/** Rounds further apart than this are on different nights. */
const NIGHT_GAP_MS = 5 * HOUR_MS;
/** A report typed in the window can arrive this long after it ends. */
const ARRIVES_AFTER_MS = 4 * DAY_MS;

/** The 9am check looks at the nights of the last week. */
export const CHECK_WINDOW_DAYS = 7;
/** It adds shifts only at sites with a static shift a person recorded this recently. */
export const RECENT_SHIFT_DAYS = 90;
/** …and only for nights with at least this many rounds. */
export const MIN_ROUNDS_TO_ADD = 3;
/** Longest shift it adds. */
const MAX_SHIFT_MS = 24 * HOUR_MS;

export type Round = { at: Date; name: string | null };

/** What a guard's round is filed as. */
const ROUND_KINDS = new Set(["PATROL", "STATIC_GUARDING_SHIFT", "DOG_HANDLER_SHIFT"]);

/** Whether a report is a guard's round: it says it's a patrol, or doesn't
 *  say and is on a patrol form (or one reporting static / dog-handler shifts). */
export function isRound(visitType: string | null, form: { jobType: string; name: string }): boolean {
  if (visitType) return ROUND_KINDS.has(visitType);
  return ROUND_KINDS.has(form.jobType) || /patrol/i.test(form.name);
}

/** Fit a proposed shift around shifts already recorded just before or after
 *  the rounds (none of them covers a round); null when one sits among them. */
export function fitAround(p: Span, first: Date, last: Date, shifts: Span[]): Span | null {
  let { start, end } = p;
  for (const s of shifts) {
    if (!(s.start < end && s.end > start)) continue;
    if (s.end <= first) start = s.end > start ? s.end : start;
    else if (s.start >= last) end = s.start < end ? s.start : end;
  }
  return shifts.some((s) => s.start < end && s.end > start) ? null : { start, end };
}
export type Span = { start: Date; end: Date };
export type TimesFrom = "site" | "client" | "site-any-day" | "rounds";

export const TIMES_FROM_TEXT: Record<TimesFrom, string> = {
  site: "the site's usual times for that day",
  client: "the client's usual times for that day",
  "site-any-day": "the site's usual times",
  rounds: "the rounds' times",
};

const floorHalfHour = (d: Date) => new Date(Math.floor(d.getTime() / (30 * MIN_MS)) * 30 * MIN_MS);
const ceilHalfHour = (d: Date) => new Date(Math.ceil(d.getTime() / (30 * MIN_MS)) * 30 * MIN_MS);
const covers = (s: Span, at: Date) =>
  at.getTime() >= s.start.getTime() - SLACK_MS && at.getTime() <= s.end.getTime() + SLACK_MS;

function dayPlus(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}
const weekdayOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
};

/** Rounds no shift covers, in nights (split where they're 5+ hours apart). */
export function uncoveredNights(rounds: Round[], shifts: Span[]): Round[][] {
  const loose = rounds.filter((r) => !shifts.some((s) => covers(s, r.at))).sort((a, b) => a.at.getTime() - b.at.getTime());
  const nights: Round[][] = [];
  for (const r of loose) {
    const last = nights[nights.length - 1];
    if (last && r.at.getTime() - last[last.length - 1]!.at.getTime() <= NIGHT_GAP_MS) last.push(r);
    else nights.push([r]);
  }
  return nights;
}

export type Slot = { hhmm: string; minutes: number };

/**
 * The usual shifts among these, on one weekday (Monday = 0) or on any day
 * (null): each start (UK clock) and length (to the half hour) seen, the most
 * common first, the latest on a tie — a site with a day and a night shift has
 * two.
 */
export function usualSlots(shifts: Span[], weekday: number | null): (Slot & { count: number })[] {
  const counts = new Map<string, { slot: Slot; count: number; latest: number }>();
  for (const s of shifts) {
    const m = ukMoment(s.start);
    if (weekday !== null && m.weekday !== weekday) continue;
    const minutes = Math.round((s.end.getTime() - s.start.getTime()) / (30 * MIN_MS)) * 30;
    if (minutes <= 0) continue;
    const key = `${m.hhmm}|${minutes}`;
    const c = counts.get(key) ?? { slot: { hhmm: m.hhmm, minutes }, count: 0, latest: 0 };
    c.count++;
    c.latest = Math.max(c.latest, s.start.getTime());
    counts.set(key, c);
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || b.latest - a.latest)
    .map((c) => ({ ...c.slot, count: c.count }));
}

/** The most usual shift (usualSlots' first), or null. */
export function usualSlot(shifts: Span[], weekday: number | null): Slot | null {
  const top = usualSlots(shifts, weekday)[0];
  return top ? { hhmm: top.hhmm, minutes: top.minutes } : null;
}

function slotOn(day: string, slot: Slot): Span {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = slot.hhmm.split(":").map(Number);
  const start = ukWallClockToUtc(y!, m!, d!, hh!, mm!);
  return { start, end: new Date(start.getTime() + slot.minutes * MIN_MS) };
}

/** The shift to add for a night's rounds (see the file comment). */
export function proposeShift(
  night: Round[],
  usual: { site: Span[]; client: Span[] },
): Span & { timesFrom: TimesFrom } {
  const first = night[0]!.at;
  const last = night[night.length - 1]!.at;
  const firstDay = ukMoment(first).day;
  type Cand = Span & { timesFrom: TimesFrom; rank: number; covered: number; count: number };
  const cands: Cand[] = [];
  for (const day of [dayPlus(firstDay, -1), firstDay]) {
    const wd = weekdayOf(day);
    const options: [TimesFrom, (Slot & { count: number })[]][] = [
      ["site", usualSlots(usual.site, wd)],
      ["client", usualSlots(usual.client, wd)],
      ["site-any-day", usualSlots(usual.site, null)],
    ];
    options.forEach(([timesFrom, slots], rank) => {
      for (const slot of slots.slice(0, 4)) {
        const span = slotOn(day, slot);
        const covered = night.filter((r) => covers(span, r.at)).length;
        if (covered * 2 >= night.length) cands.push({ ...span, timesFrom, rank, covered, count: slot.count });
      }
    });
  }
  // The site's own times first; then the one covering most rounds; then the
  // most usual; then the one starting nearest the first round.
  cands.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.covered - a.covered ||
      b.count - a.count ||
      Math.abs(a.start.getTime() - first.getTime()) - Math.abs(b.start.getTime() - first.getTime()),
  );
  const best = cands[0];
  if (!best) {
    return {
      start: floorHalfHour(new Date(first.getTime() - SLACK_MS)),
      end: ceilHalfHour(new Date(last.getTime() + SLACK_MS)),
      timesFrom: "rounds",
    };
  }
  let { start, end } = best;
  if (first.getTime() < start.getTime() - SLACK_MS) start = floorHalfHour(new Date(first.getTime() - SLACK_MS));
  if (last.getTime() > end.getTime() + SLACK_MS) end = ceilHalfHour(new Date(last.getTime() + SLACK_MS));
  return { start, end, timesFrom: best.timesFrom };
}

/** The names typed most on these rounds (free text — they may not be app users). */
export function guardNames(rounds: Round[], n = 3): string[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const r of rounds) {
    const name = r.name?.replace(/\s+/g, " ").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const c = counts.get(key) ?? { name, count: 0 };
    c.count++;
    counts.set(key, c);
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, n)
    .map((c) => c.name);
}

function mostCommon<T extends string>(values: (T | null)[]): T | null {
  const counts = new Map<T, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// ── Finding them ──────────────────────────────────────────────────────────

export type MissingNight = {
  siteId: string;
  siteName: string;
  siteCode: string | null;
  /** UK day the shift starts. */
  night: string;
  start: Date;
  end: Date;
  timesFrom: TimesFrom;
  rounds: number;
  firstRound: Date;
  lastRound: Date;
  guardNames: string[];
  type: "STATIC_GUARDING" | "DOG_HANDLER";
  officerId: string | null;
  officerName: string | null;
  /** Null when the 9am check adds it; else why it doesn't. */
  notAdded: string | null;
};

export type SiteShifts = {
  siteId: string;
  siteName: string;
  siteCode: string | null;
  /** Shifts a person recorded (or checked) there in the last 8 weeks — for the pattern. */
  recorded: PastShift[];
  /** Every shift there in the window (any status, auto-added ones too). */
  inWindow: { start: Date; end: Date; autoAddedBy: string | null }[];
  nights: MissingNight[];
};

/**
 * The nights in [from, until] whose rounds no shift covers, at each site with
 * such rounds (or at `siteIds`, with or without), with the shift to add and
 * whether the 9am check would add it.
 */
export async function findMissingStaticShifts(opts: {
  from: Date;
  until: Date;
  now: Date;
  siteIds?: string[];
}): Promise<SiteShifts[]> {
  const { from, until, now } = opts;
  const reports = await prisma.fastFieldReport.findMany({
    where: {
      status: "UNMATCHED",
      unlinkedAt: null,
      form: { mode: "ON" },
      siteId: opts.siteIds ? { in: opts.siteIds } : { not: null },
      submittedAt: { gte: new Date(from.getTime() - DAY_MS), lte: new Date(until.getTime() + ARRIVES_AFTER_MS) },
    },
    select: { siteId: true, submittedAt: true, answers: true, form: { select: { jobType: true, name: true } } },
  });
  const roundsBySite = new Map<string, Round[]>();
  for (const r of reports) {
    const facts = extractFacts({
      submittedAt: r.submittedAt,
      answers: (Array.isArray(r.answers) ? r.answers : []) as FastFieldAnswer[],
    });
    if (!isRound(facts.visitType, r.form)) continue;
    const span = reportSpan(facts);
    if (!span || span.from < from || span.from > until) continue;
    roundsBySite.set(r.siteId!, [...(roundsBySite.get(r.siteId!) ?? []), { at: span.from, name: facts.officerName ?? facts.officerText }]);
  }
  const siteIds = Array.from(new Set([...roundsBySite.keys(), ...(opts.siteIds ?? [])]));
  if (!siteIds.length) return [];

  const recentFrom = new Date(now.getTime() - RECENT_SHIFT_DAYS * DAY_MS);
  const [sites, shifts, people] = await Promise.all([
    prisma.site.findMany({
      where: { id: { in: siteIds }, active: true },
      select: { id: true, name: true, code: true, customerId: true },
    }),
    prisma.shift.findMany({
      where: {
        siteId: { in: siteIds },
        scheduledStartsAt: { gte: new Date(Math.min(recentFrom.getTime(), from.getTime() - DAY_MS)), lte: new Date(until.getTime() + DAY_MS) },
      },
      select: {
        siteId: true,
        type: true,
        officerId: true,
        scheduledStartsAt: true,
        scheduledEndsAt: true,
        actualStartedAt: true,
        actualEndedAt: true,
        autoAddedBy: true,
        autoAddedCheckedAt: true,
      },
    }),
    prisma.user.findMany({ where: { role: "OFFICER", active: true }, select: { id: true, name: true } }),
  ]);
  const customerIds = Array.from(new Set(sites.map((s) => s.customerId).filter((x): x is string => !!x)));
  const patternFrom = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
  const clientShifts = customerIds.length
    ? await prisma.shift.findMany({
        where: {
          site: { customerId: { in: customerIds } },
          scheduledStartsAt: { gte: patternFrom, lt: now },
          OR: [{ autoAddedBy: null }, { autoAddedCheckedAt: { not: null } }],
        },
        select: { scheduledStartsAt: true, scheduledEndsAt: true, site: { select: { customerId: true } } },
      })
    : [];

  const personName = new Map(people.map((p) => [p.id, p.name]));
  const companyAccounts = people.filter((p) => isCompanyAccount(p.name));
  const out: SiteShifts[] = [];
  for (const site of sites) {
    const here = shifts.filter((s) => s.siteId === site.id);
    const spans = here.map((s) => ({
      start: new Date(Math.min(s.scheduledStartsAt.getTime(), s.actualStartedAt?.getTime() ?? Infinity)),
      end: new Date(Math.max(s.scheduledEndsAt.getTime(), s.actualEndedAt?.getTime() ?? 0)),
    }));
    // What a person recorded (or checked) — what the usual times and officer
    // are learned from, and what makes the site one with static guarding.
    const byPeople = here.filter((s) => !s.autoAddedBy || s.autoAddedCheckedAt);
    const recent = byPeople.filter((s) => s.scheduledStartsAt >= recentFrom && s.scheduledStartsAt < now);
    const recorded = recent
      .filter((s) => s.scheduledStartsAt >= patternFrom)
      .map((s) => ({ start: s.scheduledStartsAt, end: s.scheduledEndsAt, officerId: s.officerId }));
    const usual = {
      site: recorded.length ? recorded : recent.map((s) => ({ start: s.scheduledStartsAt, end: s.scheduledEndsAt })),
      client: clientShifts
        .filter((s) => site.customerId && s.site.customerId === site.customerId)
        .map((s) => ({ start: s.scheduledStartsAt, end: s.scheduledEndsAt })),
    };
    // The officer: the one usually on the site's shifts, if still active;
    // else the company account.
    const usualId = mostCommon(recent.map((s) => s.officerId));
    const officerId =
      (usualId && personName.has(usualId) ? usualId : null) ??
      (companyAccounts.find((c) => recent.some((s) => s.officerId === c.id)) ?? companyAccounts[0])?.id ??
      null;
    const type = (mostCommon(recent.map((s) => s.type)) ?? "STATIC_GUARDING") as MissingNight["type"];

    const nights: MissingNight[] = uncoveredNights(roundsBySite.get(site.id) ?? [], spans).map((night) => {
      const proposed = proposeShift(night, usual);
      const fitted = fitAround(proposed, night[0]!.at, night[night.length - 1]!.at, spans);
      const p = { ...proposed, ...(fitted ?? {}) };
      const overlap = fitted ? null : spans.find((s) => s.start < p.end && s.end > p.start);
      const notAdded = !recent.length
        ? `${site.name} has had no static shift recorded in the last ${RECENT_SHIFT_DAYS} days, so these may not be a static guard's rounds (a patrol?). Add the shift by hand if it was guarded.`
        : night.length < MIN_ROUNDS_TO_ADD
          ? `Only ${night.length} round${night.length === 1 ? "" : "s"} — too few to be sure it was a static shift. Add it by hand if it was.`
          : p.end > now
            ? "The shift isn't over yet — the next check adds it."
            : p.end.getTime() - p.start.getTime() > MAX_SHIFT_MS
              ? "Its rounds run for more than 24 hours — add the shifts by hand."
              : overlap
                ? `It overlaps the shift already there (${formatDateTime(overlap.start)}–${formatTime(overlap.end)}), but some rounds are outside that shift's times — check them.`
                : null;
      return {
        siteId: site.id,
        siteName: site.name,
        siteCode: site.code,
        night: ukDayString(p.start),
        start: p.start,
        end: p.end,
        timesFrom: p.timesFrom,
        rounds: night.length,
        firstRound: night[0]!.at,
        lastRound: night[night.length - 1]!.at,
        guardNames: guardNames(night),
        type,
        officerId,
        officerName: officerId ? (personName.get(officerId) ?? null) : null,
        notAdded,
      };
    });
    out.push({
      siteId: site.id,
      siteName: site.name,
      siteCode: site.code,
      recorded,
      inWindow: here
        .filter((s) => s.scheduledStartsAt >= from && s.scheduledStartsAt <= until)
        .map((s) => ({ start: s.scheduledStartsAt, end: s.scheduledEndsAt, autoAddedBy: s.autoAddedBy })),
      nights,
    });
  }
  return out;
}

// ── The 9am check ─────────────────────────────────────────────────────────

type RunNight = {
  siteId: string;
  site: string;
  night: string;
  start: string;
  end: string;
  rounds: number;
  guardNames: string[];
  officer: string | null;
  timesFrom: TimesFrom;
};

/** What a run did — kept on the daily-check settings row (staticShiftsResult). */
export type StaticShiftRun = {
  ranAt: string;
  trigger: "cron" | "manual";
  window: { from: string; until: string };
  added: (RunNight & { shiftId: string; billed: boolean })[];
  notAdded: (RunNight & { why: string })[];
};

/** UK midnight starting the day `days` before `now`'s UK day. */
function ukDayStart(now: Date, days: number): Date {
  const day = dayPlus(ukDayString(now), -days);
  const [y, m, d] = day.split("-").map(Number);
  return ukWallClockToUtc(y!, m!, d!, 0, 0);
}

/** Whether `now` is in the 9 o'clock hour, UK time (the cron fires at 08:00
 *  and 09:00 UTC; one of them is 9am in London, summer or winter). */
export function isNineUk(now: Date): boolean {
  return ukMoment(now).hhmm.startsWith("09:");
}

/**
 * The 9am check: every night of the last week whose rounds no shift covers
 * and that it's sure about (see the file comment) gets its shift — marked
 * "Auto-added — check it" (autoAddedBy "shift-check"), billed and paid like
 * "Record a completed shift", with a history line. The rest are listed. The
 * result is kept for Admin → Daily check.
 */
export async function runStaticShiftCheck(opts: {
  trigger: "cron" | "manual";
  byUserId?: string | null;
  now?: Date;
}): Promise<StaticShiftRun> {
  const now = opts.now ?? new Date();
  const from = ukDayStart(now, CHECK_WINDOW_DAYS);
  const sites = await findMissingStaticShifts({ from, until: now, now });
  const run: StaticShiftRun = {
    ranAt: now.toISOString(),
    trigger: opts.trigger,
    window: { from: from.toISOString(), until: now.toISOString() },
    added: [],
    notAdded: [],
  };
  for (const n of sites.flatMap((s) => s.nights)) {
    const row: RunNight = {
      siteId: n.siteId,
      site: n.siteName,
      night: n.night,
      start: n.start.toISOString(),
      end: n.end.toISOString(),
      rounds: n.rounds,
      guardNames: n.guardNames,
      officer: n.officerName,
      timesFrom: n.timesFrom,
    };
    if (n.notAdded) {
      run.notAdded.push({ ...row, why: n.notAdded });
      continue;
    }
    const roundsText = `${n.rounds} FastField rounds (${formatDateTime(n.firstRound)}–${formatTime(n.lastRound)})`;
    const res = await addStaticShift({
      siteId: n.siteId,
      type: n.type,
      start: n.start,
      end: n.end,
      officerId: n.officerId,
      by: AUTO_ADDED_BY_CHECK,
      byUserId: opts.byUserId ?? null,
      reason: `${roundsText} with no shift; times from ${TIMES_FROM_TEXT[n.timesFrom]}`,
      notes: `Added by the 9am check: ${roundsText} with no shift recorded.${
        n.guardNames.length ? ` Name${n.guardNames.length === 1 ? "" : "s"} typed on the rounds: ${n.guardNames.join(", ")}.` : ""
      } Times from ${TIMES_FROM_TEXT[n.timesFrom]} — check them, and the officer.`,
      now,
    });
    if (res.ok) run.added.push({ ...row, shiftId: res.id, billed: res.billed });
    else run.notAdded.push({ ...row, why: res.error });
  }
  await prisma.dailyCheckSettings.upsert({
    where: { id: 1 },
    create: { id: 1, staticShiftsRanAt: now, staticShiftsResult: run },
    update: { staticShiftsRanAt: now, staticShiftsResult: run },
  });
  return run;
}
