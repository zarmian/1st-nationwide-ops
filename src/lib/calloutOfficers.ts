import { prisma } from "@/lib/db";
import { ukWallClockToUtc } from "@/lib/dates";
import { extractFacts, pickOfficer, type FastFieldAnswer, type PersonRow } from "@/lib/fastfield";
import { SHIFT_HOURS, addDays, dateKey } from "@/lib/rota";

/**
 * Callouts on the right officer: who should have done a job, from what the
 * app knows.
 *
 *  1. **The report.** An officer's own report on the job (the /submit form
 *     they sent, or a FastField report naming them) says who did it.
 *  2. **The rota and who usually does the site.** The app learns, from the
 *     last LEARN_DAYS days of jobs, which officers usually do each site —
 *     and, for a site with few jobs, its postcode area (BR, SE, RG…). Of
 *     those, the one on the rota (North / South Mobile) when the job was done
 *     is the one expected.
 *  3. **Who usually does it.** With nobody usual on the rota then, one
 *     officer who does most of the site's (or area's) work is expected — a
 *     weaker sign, so the daily check only suggests it.
 *
 * Only our own active officers (role OFFICER) are ever expected — never the
 * company's own account ("1st Nationwide Security": FastField reports sent
 * from the shared company login, and callouts logged without a name, land on
 * it). That account isn't a person: it's never learned from, and a job on it
 * counts as having no officer yet. Pure helpers below; loaders at the end. Used by the daily check (lib/dailyCheck.ts) and
 * the Claude connector (review_callout_officers).
 */

export const LEARN_DAYS = 120;
/** A site needs this many past jobs to be judged on its own; else its area. */
export const MIN_SITE_JOBS = 3;
export const MIN_AREA_JOBS = 5;
/** An officer doing at least this share of a site's jobs is one of its usual officers. */
export const USUAL_SHARE = 0.2;
/** One officer doing at least this share is "the" usual officer. */
export const MAIN_SHARE = 0.6;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** A done time further than this from the job's scheduled time is when it was
 *  recorded (an import marking it done days later), not when it was done. */
export const MAX_DONE_DRIFT_MS = 12 * HOUR_MS;

// ── Areas and what's usual ─────────────────────────────────────────────────

/** A UK postcode's area — its leading letters ("BR6 0JB" → "BR", "E4 9JG" → "E"). */
export function postcodeArea(postcode: string | null | undefined): string | null {
  const m = (postcode ?? "").trim().toUpperCase().match(/^([A-Z]{1,2})\d/);
  return m ? m[1] : null;
}

/** The company's own officer account ("1st Nationwide Security"), not a person. */
export function isCompanyAccount(name: string): boolean {
  return /\bnationwide\b/i.test(name);
}

export type Share = { officerId: string; count: number; share: number };

export type Patterns = {
  site: Map<string, { total: number; shares: Share[] }>;
  area: Map<string, { total: number; shares: Share[] }>;
};

function tally(rows: { key: string | null; officerId: string; count: number }[]) {
  const counts = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!r.key) continue;
    const m = counts.get(r.key) ?? new Map<string, number>();
    m.set(r.officerId, (m.get(r.officerId) ?? 0) + r.count);
    counts.set(r.key, m);
  }
  const out = new Map<string, { total: number; shares: Share[] }>();
  for (const [key, m] of counts) {
    const total = Array.from(m.values()).reduce((a, b) => a + b, 0);
    const shares = Array.from(m.entries())
      .map(([officerId, count]) => ({ officerId, count, share: count / total }))
      .sort((a, b) => b.count - a.count || a.officerId.localeCompare(b.officerId));
    out.set(key, { total, shares });
  }
  return out;
}

/** Who did each site's (and each area's) past jobs. */
export function learnPatterns(
  history: { siteId: string; area: string | null; officerId: string; count: number }[],
): Patterns {
  return {
    site: tally(history.map((h) => ({ key: h.siteId, officerId: h.officerId, count: h.count }))),
    area: tally(history.map((h) => ({ key: h.area, officerId: h.officerId, count: h.count }))),
  };
}

export type Usual = { basis: "site" | "area" | null; total: number; shares: Share[] };

/** The site's usual officers — its own record when it has enough jobs, else its area's. */
export function usualFor(p: Patterns, siteId: string, area: string | null): Usual {
  const s = p.site.get(siteId);
  if (s && s.total >= MIN_SITE_JOBS) return { basis: "site", ...s };
  const a = area ? p.area.get(area) : undefined;
  if (a && a.total >= MIN_AREA_JOBS) return { basis: "area", ...a };
  return { basis: null, total: 0, shares: [] };
}

// ── The rota ───────────────────────────────────────────────────────────────

export type RotaWindow = { officerId: string; start: Date; end: Date };

/** A rota shift's hours as UTC instants (UK wall clock, clock changes included). */
export function rotaWindow(day: string, shift: keyof typeof SHIFT_HOURS): { start: Date; end: Date } {
  const h = SHIFT_HOURS[shift];
  const at = (d: string, hhmm: string) => {
    const [y, m, dd] = d.split("-").map(Number);
    const [hh, mm] = hhmm.split(":").map(Number);
    return ukWallClockToUtc(y!, m!, dd!, hh!, mm!);
  };
  return { start: at(day, h.start), end: at(h.endsNextDay ? addDays(day, 1) : day, h.end) };
}

/** Officers on the rota at a moment. */
export function onShiftAt(windows: RotaWindow[], at: Date): string[] {
  const t = at.getTime();
  return Array.from(
    new Set(windows.filter((w) => w.start.getTime() <= t && t < w.end.getTime()).map((w) => w.officerId)),
  );
}

// ── Who should it be ───────────────────────────────────────────────────────

export type ExpectedHow = "report" | "rota" | "usual";
export type Expected = { officerId: string; how: ExpectedHow } | null;

export function expectedOfficer(args: { reportOfficerId: string | null; usual: Usual; onShift: string[] }): Expected {
  if (args.reportOfficerId) return { officerId: args.reportOfficerId, how: "report" };
  const usual = args.usual.shares.filter((s) => s.share >= USUAL_SHARE);
  const onDuty = usual.filter((s) => args.onShift.includes(s.officerId));
  if (onDuty.length) return { officerId: onDuty[0].officerId, how: "rota" }; // busiest first
  const main = args.usual.shares[0];
  if (main && main.share >= MAIN_SHARE) return { officerId: main.officerId, how: "usual" };
  return null;
}

export type Verdict =
  /** Its officer fits. */
  | { kind: "ok" }
  /** No officer: put this one on it — `sure` when the report or the rota says so. */
  | { kind: "fill"; officerId: string; how: ExpectedHow; sure: boolean }
  /** Its officer looks wrong: this one fits better. */
  | { kind: "check"; officerId: string; how: ExpectedHow }
  /** Nothing to go on. */
  | { kind: "unknown" };

export function judge(assignedId: string | null, expected: Expected, usual: Usual): Verdict {
  if (!expected) return assignedId ? { kind: "ok" } : { kind: "unknown" };
  if (!assignedId) return { kind: "fill", officerId: expected.officerId, how: expected.how, sure: expected.how !== "usual" };
  if (assignedId === expected.officerId) return { kind: "ok" };
  // Only "usually does it": anyone who does a fair share of the site's work fits.
  if (expected.how === "usual" && usual.shares.some((s) => s.officerId === assignedId && s.share >= USUAL_SHARE)) {
    return { kind: "ok" };
  }
  return { kind: "check", officerId: expected.officerId, how: expected.how };
}

/** Why, in plain words, for the email, the page and Claude. */
export function verdictWhy(
  v: Verdict,
  names: (id: string) => string,
  onShift: string[],
  /** False when the job's time was too unclear to look at the rota. */
  rotaUsed = true,
): string {
  if (v.kind !== "fill" && v.kind !== "check") return "";
  const who = names(v.officerId);
  if (v.how === "report") return `${who}'s report is on it.`;
  if (v.how === "rota") return `${who} usually does this site and was on the rota then.`;
  const rota = !rotaUsed
    ? " (when it was done isn't clear, so the rota wasn't used)"
    : onShift.length
      ? ` (on the rota then: ${onShift.map(names).join(", ")})`
      : " (nobody on the rota then)";
  return `${who} usually does this site${rota}.`;
}

// ── Loading ────────────────────────────────────────────────────────────────

export type JobForCheck = {
  id: string;
  siteId: string;
  postcode: string | null;
  /** When it was done (else scheduled). */
  at: Date;
  /** False when the recorded done time is far from the schedule (see
   *  MAX_DONE_DRIFT_MS): `at` is then the schedule, and the rota isn't used. */
  timeSure: boolean;
  assignedToUserId: string | null;
  /** Officers who sent a /submit report on it. */
  submitterIds: string[];
  /** Its FastField reports' answers, to read the officer named. */
  fastfield: { submittedAt: Date; answers: unknown }[];
};

export type OfficerCheckRow = {
  jobId: string;
  siteId: string;
  at: Date;
  /** Its officer now — possibly the company account (then judged as none). */
  assignedId: string | null;
  onCompanyAccount: boolean;
  verdict: Verdict;
  why: string;
  onShift: string[];
};

export type OfficerCheckContext = {
  patterns: Patterns;
  windows: RotaWindow[];
  /** Our active officers who are people (not the company account). */
  officers: PersonRow[];
  /** The company's own account(s): a job on one has no officer yet. */
  companyIds: Set<string>;
  name: (id: string) => string;
};

/** What the check needs: past jobs to learn from, the rota around the
 *  given span (the jobs' own times — see rotaSpan), and our active officers. */
export async function loadOfficerCheckContext(from: Date, until: Date, now = new Date()): Promise<OfficerCheckContext> {
  const since = new Date(now.getTime() - LEARN_DAYS * DAY_MS);
  const [officers, history, rota] = await Promise.all([
    prisma.user.findMany({
      where: { role: "OFFICER" },
      select: { id: true, name: true, siaNumber: true, active: true },
    }),
    prisma.job.groupBy({
      by: ["siteId", "assignedToUserId"],
      where: {
        siteId: { not: null },
        assignedToUserId: { not: null },
        handledByPartnerId: null,
        status: { not: "CANCELLED" },
        OR: [{ completedAt: { gte: since } }, { completedAt: null, scheduledFor: { gte: since } }],
      },
      _count: { _all: true },
    }),
    prisma.rotaAssignment.findMany({
      where: { date: { gte: new Date(from.getTime() - 2 * DAY_MS), lte: new Date(until.getTime() + DAY_MS) } },
      select: { date: true, shift: true, officerId: true },
    }),
  ]);
  const companyIds = new Set(officers.filter((o) => isCompanyAccount(o.name)).map((o) => o.id));
  const people = officers
    .filter((o) => o.active && !companyIds.has(o.id))
    .map(({ id, name, siaNumber }) => ({ id, name, siaNumber }));
  const active = new Set(people.map((o) => o.id));
  const siteIds = Array.from(new Set(history.map((h) => h.siteId!).filter(Boolean)));
  const sites = siteIds.length
    ? await prisma.site.findMany({ where: { id: { in: siteIds } }, select: { id: true, postcode: true } })
    : [];
  const areaOf = new Map(sites.map((s) => [s.id, postcodeArea(s.postcode)]));
  const patterns = learnPatterns(
    history
      .filter((h) => h.siteId && h.assignedToUserId && active.has(h.assignedToUserId))
      .map((h) => ({
        siteId: h.siteId!,
        area: areaOf.get(h.siteId!) ?? null,
        officerId: h.assignedToUserId!,
        count: h._count._all,
      })),
  );
  const windows = rota.map((r) => ({ officerId: r.officerId, ...rotaWindow(dateKey(r.date), r.shift) }));
  const names = new Map(officers.map((o) => [o.id, o.name]));
  return {
    patterns,
    windows,
    officers: people,
    companyIds,
    name: (id) => names.get(id) ?? "someone not on the officer list",
  };
}

/** The span to load the rota for: the jobs' own times (a job can be checked
 *  later than it was done), else the given period. */
export function rotaSpan(jobs: { at: Date }[], from: Date, until: Date): { from: Date; until: Date } {
  if (!jobs.length) return { from, until };
  const t = jobs.map((j) => j.at.getTime());
  return { from: new Date(Math.min(...t)), until: new Date(Math.max(...t)) };
}

/** Judge each job against the report, the rota and who usually does its site. */
export function checkJobs(jobs: JobForCheck[], ctx: OfficerCheckContext): OfficerCheckRow[] {
  const officerIds = new Set(ctx.officers.map((o) => o.id));
  return jobs.map((j) => {
    const submitter = j.submitterIds.find((id) => officerIds.has(id)) ?? null;
    const named = submitter
      ? null
      : (j.fastfield
          .map((r) =>
            pickOfficer(
              extractFacts({ submittedAt: r.submittedAt, answers: (Array.isArray(r.answers) ? r.answers : []) as FastFieldAnswer[] }),
              ctx.officers,
            ),
          )
          .find((id): id is string => id !== null) ?? null);
    const usual = usualFor(ctx.patterns, j.siteId, postcodeArea(j.postcode));
    // Who was on the rota — only when we know when it was done.
    const onShift = j.timeSure ? onShiftAt(ctx.windows, j.at) : [];
    // On the company account = no person on it yet.
    const onCompanyAccount = j.assignedToUserId != null && ctx.companyIds.has(j.assignedToUserId);
    const assigned = onCompanyAccount ? null : j.assignedToUserId;
    const verdict = judge(assigned, expectedOfficer({ reportOfficerId: submitter ?? named, usual, onShift }), usual);
    return {
      jobId: j.id,
      siteId: j.siteId,
      at: j.at,
      assignedId: j.assignedToUserId,
      onCompanyAccount,
      verdict,
      why: verdictWhy(verdict, ctx.name, onShift, j.timeSure),
      onShift,
    };
  });
}

/** Work under way or done: only then is "who did it" a fair question. */
const UNDER_WAY_OR_DONE = new Set(["IN_PROGRESS", "SUBMITTED", "REVIEW_PENDING", "APPROVED", "SENT_TO_CLIENT", "CLOSED"]);

/** The fields a job query needs for checkJobs (a Prisma `select`). */
export const JOB_CHECK_SELECT = {
  id: true,
  siteId: true,
  status: true,
  scheduledFor: true,
  startedAt: true,
  completedAt: true,
  assignedToUserId: true,
  site: { select: { postcode: true } },
  formSubmissions: { select: { submittedByUserId: true } },
  fastfieldReports: { select: { submittedAt: true, answers: true } },
} as const;

/** A job as checkJobs takes it — null for one still waiting to be done (or
 *  with no site or time). */
export function jobForCheck(j: {
  id: string;
  siteId: string | null;
  status: string;
  scheduledFor: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt?: Date;
  assignedToUserId: string | null;
  site: { postcode: string | null } | null;
  formSubmissions: { submittedByUserId: string | null }[];
  fastfieldReports: { submittedAt: Date; answers: unknown }[];
}): JobForCheck | null {
  if (!UNDER_WAY_OR_DONE.has(j.status) && !j.startedAt && !j.completedAt) return null;
  const done = j.startedAt ?? j.completedAt;
  // A done time far from the schedule is when it was recorded, not done.
  const drifted =
    done != null && j.scheduledFor != null && Math.abs(done.getTime() - j.scheduledFor.getTime()) > MAX_DONE_DRIFT_MS;
  const at = drifted ? j.scheduledFor : (done ?? j.scheduledFor ?? j.createdAt ?? null);
  if (!j.siteId || !at) return null;
  return {
    id: j.id,
    siteId: j.siteId,
    postcode: j.site?.postcode ?? null,
    at,
    timeSure: !drifted,
    assignedToUserId: j.assignedToUserId,
    submitterIds: j.formSubmissions.map((s) => s.submittedByUserId).filter((x): x is string => Boolean(x)),
    fastfield: j.fastfieldReports,
  };
}
