import type { FastFieldReportStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  extractFacts,
  pickSite,
  reportSpan,
  type CustomerRow,
  type FastFieldAnswer,
  type ReportSpan,
  type SiteRow,
} from "@/lib/fastfield";
import { formatDateTime, formatTime, ukDayString, ukWallClockToUtc } from "@/lib/dates";

/**
 * Weekly site report: every FastField report for one site over a period, day
 * by day — on Reports → Weekly site report, and as one PDF with all the
 * reports in it (WeeklySiteReportPdf.tsx). The period is a week, Monday to
 * Sunday, or — the owner's option, Dec 2026 — a start date and the next 8
 * days (27 Nov → 5 Dec: CUSTOM_DAYS days).
 *
 * Which reports are the site's:
 *  - a report on a job, patrol visit or shift belongs to that activity's site;
 *  - one on nothing belongs to the site the robot matched it to;
 *  - one the robot matched to no site (filed before the site was added to the
 *    app, say) belongs to the site its typed name, postcode or GPS points to —
 *    the robot's own pickSite, among the form's client's sites when the form
 *    is set to one client.
 * Every status counts: linked, created, waiting and set aside — the reports
 * of a skipped place are still that site's reports.
 *
 * Which day: only the time typed in the form — never the phone's opened /
 * finished times, never the send time. A report goes on the UK day of its
 * typed arrival (else its typed departure). One with no usable typed time
 * can't be put on a day: those FastField received during the period are
 * listed on the page so someone can look, and are not in the PDF.
 */

export type UkDay = { year: number; month: number; day: number };

const TZ = "Europe/London";
const DAY_MS = 24 * 60 * 60 * 1000;
/** A typed time is believed up to 72 h before the report was sent (the date
 *  reader's pickReading), so a report typed in the period can arrive up to
 *  three days after it ends — and up to 15 minutes before a typed time. */
const ARRIVES_AFTER_MS = 4 * DAY_MS;
const ARRIVES_BEFORE_MS = 60 * 60 * 1000;

const pad = (n: number) => n.toString().padStart(2, "0");

/** "2026-11-23". */
export function ymd(d: UkDay): string {
  return `${d.year}-${pad(d.month)}-${pad(d.day)}`;
}

/** A real calendar date from "YYYY-MM-DD", or null. */
export function parseYmd(s: string | null | undefined): UkDay | null {
  const m = typeof s === "string" ? s.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  if (!m) return null;
  const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day));
  return t.getUTCFullYear() === d.year && t.getUTCMonth() === d.month - 1 && t.getUTCDate() === d.day
    ? d
    : null;
}

/** The calendar day `n` days after `d` (pure date sums: no clock changes). */
export function addDays(d: UkDay, n: number): UkDay {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/** The UK calendar day a moment falls on. */
export function ukDayOf(at: Date): UkDay {
  return parseYmd(ukDayString(at))!;
}

/** The Monday of the week `d` is in (weeks run Monday to Sunday). */
export function mondayOf(d: UkDay): UkDay {
  const weekday = new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay(); // 0 = Sunday
  return addDays(d, -((weekday + 6) % 7));
}

/** A start date and the next 8 days: 27 November → 5 December. */
export const CUSTOM_DAYS = 9;

export type ReportWeek = {
  /** "week": Monday to Sunday; "custom": a start date and the next 8 days. */
  kind: "week" | "custom";
  /** The first day (a Monday for a week). */
  first: UkDay;
  /** Each day, first to last. */
  days: UkDay[];
  /** The first day 00:00 UK. */
  start: Date;
  /** 00:00 UK the day after the last (not included). A period with a clock
   *  change is an hour shorter or longer — its days are still whole UK days. */
  end: Date;
};

function periodOf(first: UkDay, length: number, kind: ReportWeek["kind"]): ReportWeek {
  const next = addDays(first, length);
  return {
    kind,
    first,
    days: Array.from({ length }, (_, i) => addDays(first, i)),
    start: ukWallClockToUtc(first.year, first.month, first.day, 0, 0),
    end: ukWallClockToUtc(next.year, next.month, next.day, 0, 0),
  };
}

/** The week `d` is in, Monday to Sunday. */
export function weekOf(d: UkDay): ReportWeek {
  return periodOf(mondayOf(d), 7, "week");
}

/** `start` and the next 8 days. */
export function periodFrom(start: UkDay): ReportWeek {
  return periodOf(start, CUSTOM_DAYS, "custom");
}

/**
 * The period a page or download asks for: `period=from&date=YYYY-MM-DD` is
 * that day and the next 8; otherwise the week of `date` (or of `week`, the
 * older links' name for it); with no date, this week.
 */
export function periodFromParams(
  p: { period?: string | null; date?: string | null; week?: string | null },
  now: Date,
): ReportWeek {
  const day = parseYmd(p.date) ?? parseYmd(p.week) ?? ukDayOf(now);
  return p.period === "from" ? periodFrom(day) : weekOf(day);
}

/** The query for a period: "period=from&date=2026-11-27" or "date=2026-11-23". */
export function periodQuery(w: ReportWeek): string {
  return w.kind === "custom" ? `period=from&date=${ymd(w.first)}` : `date=${ymd(w.first)}`;
}

/** The period just before (-1) or after (+1): a week, or the 9 days next to it. */
export function shiftPeriod(w: ReportWeek, dir: -1 | 1): ReportWeek {
  return w.kind === "custom"
    ? periodFrom(addDays(w.first, dir * CUSTOM_DAYS))
    : weekOf(addDays(w.first, dir * 7));
}

const noonOf = (d: UkDay) => ukWallClockToUtc(d.year, d.month, d.day, 12, 0);

function fmt(d: UkDay, opts: Intl.DateTimeFormatOptions): string {
  return noonOf(d).toLocaleDateString("en-GB", { timeZone: TZ, ...opts });
}

/** "Monday 23 November 2026". */
export function dayLabel(d: UkDay): string {
  return `${fmt(d, { weekday: "long" })} ${fmt(d, { day: "numeric", month: "long", year: "numeric" })}`;
}

/** "Monday 23 – Sunday 29 November 2026", "Friday 27 November – Saturday 5
 *  December 2026" — with both months / years when the period spans them. */
export function weekLabel(w: ReportWeek): string {
  const a = w.first;
  const b = w.days[w.days.length - 1]!;
  const wa = fmt(a, { weekday: "long" });
  const end = `${fmt(b, { weekday: "long" })} ${fmt(b, { day: "numeric", month: "long", year: "numeric" })}`;
  if (a.year !== b.year) {
    return `${wa} ${fmt(a, { day: "numeric", month: "long", year: "numeric" })} – ${end}`;
  }
  if (a.month !== b.month) return `${wa} ${fmt(a, { day: "numeric", month: "long" })} – ${end}`;
  return `${wa} ${a.day} – ${end}`;
}

/** A report's typed time within its day: "21:05", "21:05–21:20", or
 *  "23:50–00:10 (next day)" when it runs past midnight. */
export function dayTimeText(span: ReportSpan): string {
  const from = formatTime(span.from);
  if (span.to.getTime() === span.from.getTime()) return from;
  const fromDay = ukDayOf(span.from);
  const toDay = ukDayOf(span.to);
  if (ymd(fromDay) === ymd(toDay)) return `${from}–${formatTime(span.to)}`;
  if (ymd(addDays(fromDay, 1)) === ymd(toDay)) return `${from}–${formatTime(span.to)} (next day)`;
  return `${from}–${formatDateTime(span.to)}`;
}

// ── Which reports ───────────────────────────────────────────────────────────

/** What a stored report says about where it belongs. */
export type SiteClues = {
  siteId: string | null;
  /** On a job, patrol visit or shift. */
  attached: boolean;
  /** That activity's site (a job can have none). */
  activitySiteId: string | null;
};

/**
 * Whose report it is, as far as the stored links say: the activity's site
 * when it's on one (else the robot's match), the robot's match when it's on
 * nothing. "unknown" = on nothing and matched to no site — the typed name,
 * postcode or GPS decides (pickSite).
 */
export function storedSiteOf(r: SiteClues): string | null | "unknown" {
  if (r.attached) return r.activitySiteId ?? r.siteId;
  return r.siteId ?? "unknown";
}

export type WeeklyItem = {
  id: string;
  /** Short reference, for finding it again (first 8 of the id). */
  ref: string;
  formName: string;
  span: ReportSpan;
  timeText: string;
  /** The officer as typed in the form. */
  officer: string | null;
  /** The first written note, for the page's list. */
  summary: string | null;
  status: FastFieldReportStatus;
  submittedAt: Date;
  answers: FastFieldAnswer[];
  photoUrls: string[];
  signatureUrl: string | null;
};

export type WeekDay = { day: UkDay; ymd: string; label: string; items: WeeklyItem[] };

/** The period's reports, day by day — each day's in typed-time order.
 *  Reports outside the period are left out. */
export function groupWeek(items: WeeklyItem[], week: ReportWeek): WeekDay[] {
  const byDay = new Map(week.days.map((d) => [ymd(d), [] as WeeklyItem[]]));
  for (const it of items) byDay.get(ukDayString(it.span.from))?.push(it);
  return week.days.map((d) => ({
    day: d,
    ymd: ymd(d),
    label: dayLabel(d),
    items: (byDay.get(ymd(d)) ?? []).sort(
      (a, b) =>
        a.span.from.getTime() - b.span.from.getTime() ||
        a.span.to.getTime() - b.span.to.getTime() ||
        a.id.localeCompare(b.id),
    ),
  }));
}

export type UndatedItem = { id: string; ref: string; formName: string; receivedText: string };

export type WeeklySiteReport = {
  site: {
    id: string;
    name: string;
    code: string | null;
    address: string;
    /** The client or partner the site is for. */
    forName: string | null;
  };
  week: ReportWeek;
  weekLabel: string;
  days: WeekDay[];
  total: number;
  /** The site's reports FastField received in the period with no usable typed
   *  time — they can't be put on a day, so they aren't in the PDF. */
  undated: UndatedItem[];
};

const ref = (id: string) => id.slice(0, 8).toUpperCase();

export async function loadWeeklySiteReport(
  siteId: string,
  week: ReportWeek,
): Promise<WeeklySiteReport | null> {
  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      name: true,
      code: true,
      addressLine: true,
      postcodeFormatted: true,
      customer: { select: { name: true } },
      partner: { select: { name: true } },
    },
  });
  if (!site) return null;

  const rows = await prisma.fastFieldReport.findMany({
    where: {
      submittedAt: {
        gte: new Date(week.start.getTime() - ARRIVES_BEFORE_MS),
        lt: new Date(week.end.getTime() + ARRIVES_AFTER_MS),
      },
      OR: [
        { shift: { is: { siteId } } },
        { job: { is: { siteId } } },
        { patrolVisit: { is: { siteId } } },
        { siteId },
        // On nothing and matched to no site: the typed name decides.
        { siteId: null, shiftId: null, jobId: null, patrolVisitId: null },
      ],
    },
    orderBy: { submittedAt: "asc" },
    select: {
      id: true,
      submittedAt: true,
      answers: true,
      photoUrls: true,
      signatureUrl: true,
      officerText: true,
      siteId: true,
      lat: true,
      lng: true,
      status: true,
      shiftId: true,
      jobId: true,
      patrolVisitId: true,
      shift: { select: { siteId: true } },
      job: { select: { siteId: true } },
      patrolVisit: { select: { siteId: true } },
      form: { select: { name: true, customerId: true } },
    },
  });

  // Sites and clients for pickSite, only when a report needs it.
  let sites: SiteRow[] | null = null;
  let customers: CustomerRow[] | null = null;
  async function typedSiteIs(
    r: (typeof rows)[number],
    facts: ReturnType<typeof extractFacts>,
  ): Promise<boolean> {
    if (!facts.siteText && !facts.postcode && (r.lat == null || r.lng == null)) return false;
    if (!sites || !customers) {
      const [s, c] = await Promise.all([
        prisma.site.findMany({
          where: { active: true },
          select: {
            id: true,
            name: true,
            code: true,
            postcode: true,
            addressLine: true,
            city: true,
            lat: true,
            lng: true,
            customerId: true,
          },
        }),
        prisma.customer.findMany({ where: { active: true }, select: { id: true, name: true } }),
      ]);
      sites = s.map((x) => ({
        id: x.id,
        name: x.name,
        code: x.code,
        postcode: x.postcode,
        address: [x.addressLine, x.city].filter(Boolean).join(" "),
        lat: x.lat,
        lng: x.lng,
        customerId: x.customerId,
      }));
      customers = c;
    }
    const pool = r.form.customerId ? sites.filter((s) => s.customerId === r.form.customerId) : sites;
    const pick = pickSite(
      { siteText: facts.siteText, postcode: facts.postcode, lat: r.lat, lng: r.lng },
      pool,
      customers,
    );
    return pick.site?.id === siteId;
  }

  const items: WeeklyItem[] = [];
  const undated: UndatedItem[] = [];
  for (const r of rows) {
    const answers = (Array.isArray(r.answers) ? r.answers : []) as unknown as FastFieldAnswer[];
    const facts = extractFacts({ submittedAt: r.submittedAt, answers });
    const stored = storedSiteOf({
      siteId: r.siteId,
      attached: Boolean(r.shiftId || r.jobId || r.patrolVisitId),
      activitySiteId: r.shift?.siteId ?? r.job?.siteId ?? r.patrolVisit?.siteId ?? null,
    });
    const ours = stored === "unknown" ? await typedSiteIs(r, facts) : stored === siteId;
    if (!ours) continue;

    const span = reportSpan(facts);
    if (!span) {
      if (r.submittedAt >= week.start && r.submittedAt < week.end) {
        undated.push({
          id: r.id,
          ref: ref(r.id),
          formName: r.form.name,
          receivedText: formatDateTime(r.submittedAt),
        });
      }
      continue;
    }
    if (span.from < week.start || span.from >= week.end) continue;
    items.push({
      id: r.id,
      ref: ref(r.id),
      formName: r.form.name,
      span,
      timeText: dayTimeText(span),
      officer: facts.officerName ?? facts.officerText,
      summary: facts.summary,
      status: r.status,
      submittedAt: r.submittedAt,
      answers,
      photoUrls: r.photoUrls,
      signatureUrl: r.signatureUrl,
    });
  }

  return {
    site: {
      id: site.id,
      name: site.name,
      code: site.code,
      address: [site.addressLine, site.postcodeFormatted].filter(Boolean).join(", "),
      forName: site.customer?.name ?? site.partner?.name ?? null,
    },
    week,
    weekLabel: weekLabel(week),
    days: groupWeek(items, week),
    total: items.length,
    undated,
  };
}

/**
 * Sites for the picker: those with a FastField report matched to them in the
 * last `days` days first (the busiest first), then every other active site.
 */
export async function weeklyReportSites(
  now: Date = new Date(),
  days = 90,
): Promise<{ recent: { id: string; name: string; count: number }[]; others: { id: string; name: string }[] }> {
  const since = new Date(now.getTime() - days * DAY_MS);
  const [counts, all] = await Promise.all([
    prisma.fastFieldReport.groupBy({
      by: ["siteId"],
      where: { submittedAt: { gte: since }, siteId: { not: null } },
      _count: { _all: true },
    }),
    prisma.site.findMany({
      where: { active: true },
      select: { id: true, name: true, code: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const countOf = new Map(counts.map((c) => [c.siteId as string, c._count._all]));
  const label = (s: { name: string; code: string | null }) => (s.code ? `${s.name} (${s.code})` : s.name);
  const recent = all
    .filter((s) => countOf.has(s.id))
    .map((s) => ({ id: s.id, name: label(s), count: countOf.get(s.id)! }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const others = all.filter((s) => !countOf.has(s.id)).map((s) => ({ id: s.id, name: label(s) }));
  return { recent, others };
}
