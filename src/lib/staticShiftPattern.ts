/**
 * Static shift patterns: each site's usual static guarding / dog handling
 * shifts, learned from its recent shifts — which days of the week, at what
 * start time, how long, and who usually does them — and the shifts the
 * pattern expects that aren't on the system (the Claude connector's
 * review_static_shifts, before add_static_shift). Pure helpers; the loader is
 * in lib/mcp/tools/staticShifts.ts.
 *
 * A weekday is part of a site's pattern when it had a shift in at least half
 * of the weeks since the site's first shift in the look-back (and at least
 * twice). Its usual shift is the most common start time and length on that
 * weekday; its usual officer the one who did most of them.
 */
import { ukWallClockToUtc } from "@/lib/dates";

export const LOOKBACK_DAYS = 56;
const MIN_TIMES = 2;
const MIN_SHARE = 0.5;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export type PastShift = { start: Date; end: Date; officerId: string | null };

export type DayPattern = {
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  weekdayName: (typeof WEEKDAYS)[number];
  /** "19:00" UK. */
  startHHMM: string;
  /** Length in hours (to the half hour). */
  hours: number;
  /** Weeks with a shift that weekday, of the weeks counted. */
  seen: number;
  of: number;
  officerId: string | null;
  /** Share of that weekday's shifts the usual officer did (0–1). */
  officerShare: number;
};

const ukParts = (d: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday!);
  return { day: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour === "24" ? "00" : p.hour}:${p.minute}`, weekday };
};

/** The UK day, weekday (Monday = 0) and "HH:MM" of a moment. */
export const ukMoment = ukParts;

/** Monday of the UK week a day is in, as "YYYY-MM-DD". */
function weekOf(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d!));
  const wd = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - wd);
  return t.toISOString().slice(0, 10);
}

function mostCommon<T>(items: T[], key: (t: T) => string): { item: T; count: number } | null {
  const counts = new Map<string, { item: T; count: number }>();
  for (const it of items) {
    const k = key(it);
    const c = counts.get(k) ?? { item: it, count: 0 };
    c.count++;
    counts.set(k, c);
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count)[0] ?? null;
}

/** A site's weekly pattern from its shifts in the look-back (ending at `until`). */
export function learnPattern(shifts: PastShift[], until: Date): DayPattern[] {
  const recent = shifts.filter((s) => s.start < until && s.start.getTime() >= until.getTime() - LOOKBACK_DAYS * DAY_MS);
  if (!recent.length) return [];
  const firstWeek = weekOf(ukParts(recent.reduce((a, b) => (a.start < b.start ? a : b)).start).day);
  const lastWeek = weekOf(ukParts(new Date(until.getTime() - 1)).day);
  const weeks = Math.round((Date.parse(lastWeek) - Date.parse(firstWeek)) / (7 * DAY_MS)) + 1;

  const out: DayPattern[] = [];
  for (let wd = 0; wd < 7; wd++) {
    const onDay = recent
      .map((s) => ({ s, p: ukParts(s.start) }))
      .filter((x) => x.p.weekday === wd);
    const seen = new Set(onDay.map((x) => weekOf(x.p.day))).size;
    if (seen < MIN_TIMES || seen / weeks < MIN_SHARE) continue;
    const hoursOf = (s: PastShift) => Math.round(((s.end.getTime() - s.start.getTime()) / 3_600_000) * 2) / 2;
    const usual = mostCommon(onDay, (x) => `${x.p.hhmm}|${hoursOf(x.s)}`)!;
    const officer = mostCommon(
      onDay.filter((x) => x.s.officerId),
      (x) => x.s.officerId!,
    );
    out.push({
      weekday: wd,
      weekdayName: WEEKDAYS[wd]!,
      startHHMM: usual.item.p.hhmm,
      hours: hoursOf(usual.item.s),
      seen,
      of: weeks,
      officerId: officer?.item.s.officerId ?? null,
      officerShare: officer ? officer.count / onDay.length : 0,
    });
  }
  return out;
}

export type ExpectedShift = { day: string; start: Date; end: Date; pattern: DayPattern };

/** The shifts the pattern expects on the given UK days ("YYYY-MM-DD"). */
export function expectedShifts(pattern: DayPattern[], days: string[]): ExpectedShift[] {
  const out: ExpectedShift[] = [];
  for (const day of days) {
    const [y, m, d] = day.split("-").map(Number);
    const wd = (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
    const p = pattern.find((x) => x.weekday === wd);
    if (!p) continue;
    const [hh, mm] = p.startHHMM.split(":").map(Number);
    const start = ukWallClockToUtc(y!, m!, d!, hh!, mm!);
    out.push({ day, start, end: new Date(start.getTime() + p.hours * 3_600_000), pattern: p });
  }
  return out;
}

/** The expected shifts that nothing on the system overlaps. */
export function missingShifts(expected: ExpectedShift[], existing: { start: Date; end: Date }[]): ExpectedShift[] {
  return expected.filter((e) => !existing.some((s) => s.start < e.end && s.end > e.start));
}

/** "Every night 19:00–07:00 (12 h)"-style summary of a pattern. */
export function describePattern(pattern: DayPattern[]): string {
  if (!pattern.length) return "no regular pattern yet";
  const groups = new Map<string, DayPattern[]>();
  for (const p of pattern) {
    const end = new Date(Date.UTC(2000, 0, 1, ...(p.startHHMM.split(":").map(Number) as [number, number])) + p.hours * 3_600_000);
    const key = `${p.startHHMM}–${end.toISOString().slice(11, 16)} (${p.hours} h)`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return Array.from(groups.entries())
    .map(([times, ps]) => `${ps.length === 7 ? "every day" : ps.map((p) => p.weekdayName.slice(0, 3)).join(", ")} ${times}`)
    .join("; ");
}
