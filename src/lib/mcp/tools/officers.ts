/**
 * Who did what, for the Claude connector.
 *
 * - review_callout_officers (read): the jobs scheduled in a UK date window,
 *   each checked the way the daily check does (lib/calloutOfficers.ts) — the
 *   officer's own report, who was on the rota then, who usually does the site
 *   — with the officer it's on, the one expected and why. No money.
 * - set_activity_officer (write, scope `activity:officer`, ticked by an admin
 *   on the consent screen): put one of our officers on a job, patrol visit or
 *   shift as the one who did it, or take them off (lib/officerAssignment.ts):
 *   their pay for it is worked out again, and the history records the admin
 *   and the reason ("via Claude").
 */
import { prisma } from "@/lib/db";
import { jobScheduledRange } from "@/lib/activityWhen";
import {
  JOB_CHECK_SELECT,
  checkJobs,
  jobForCheck,
  loadOfficerCheckContext,
  postcodeArea,
  rotaSpan,
  usualFor,
} from "@/lib/calloutOfficers";
import { setActivityOfficer, type ActivityKind } from "@/lib/officerAssignment";
import {
  ToolInputError,
  isUuid,
  matchSites,
  resolveDayRange,
  ukDayOffset,
  ukIso,
  ukToday,
  type ToolContext,
} from "./common";

const VERDICT_WORD = {
  ok: "fits",
  fill: "no officer",
  check: "looks wrong",
  unknown: "no officer, and nothing to go on",
} as const;

export async function reviewCalloutOfficersTool(
  ctx: ToolContext,
  input: { from?: string; to?: string; site?: string; onlyProblems?: boolean; limit: number },
) {
  const range = resolveDayRange(input, { from: ukDayOffset(ctx.now, -6), to: ukToday(ctx.now) }, 31);
  const sites = input.site ? await matchSites(input.site) : null;
  const jobs = await prisma.job.findMany({
    where: {
      status: { not: "CANCELLED" },
      handledByPartnerId: null,
      siteId: sites ? { in: sites.ids } : { not: null },
      ...jobScheduledRange(range.fromDate, range.toDate),
    },
    select: {
      ...JOB_CHECK_SELECT,
      type: true,
      typeLabel: true,
      createdAt: true,
      site: { select: { name: true, postcode: true } },
    },
    orderBy: { scheduledFor: "asc" },
    take: 2000,
  });
  const toCheck = jobs.map(jobForCheck).filter((j): j is NonNullable<ReturnType<typeof jobForCheck>> => j !== null);
  const span = rotaSpan(toCheck, range.fromDate, range.toDate);
  const check = await loadOfficerCheckContext(span.from, span.until, ctx.now);
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const rows = checkJobs(toCheck, check);
  const tally = { checked: rows.length, fits: 0, noOfficer: 0, looksWrong: 0, nothingToGoOn: 0 };
  for (const r of rows) {
    if (r.verdict.kind === "ok") tally.fits++;
    else if (r.verdict.kind === "fill") tally.noOfficer++;
    else if (r.verdict.kind === "check") tally.looksWrong++;
    else tally.nothingToGoOn++;
  }
  const onlyProblems = input.onlyProblems ?? true;
  const shown = rows.filter((r) => !onlyProblems || r.verdict.kind === "fill" || r.verdict.kind === "check");
  return {
    scheduled: { from: range.from, to: range.to },
    ...(sites ? { sitesMatched: sites.names } : {}),
    ...tally,
    howItJudges:
      "The officer's own report on the job first; else whoever usually does the site (its own record over the last 120 days, or its postcode area's when it has few jobs) and was on the rota then; else the one officer who does most of it. A job on the company's own account (1st Nationwide Security) counts as having no officer: that account isn't a person.",
    ...(shown.length > input.limit ? { note: "More jobs than shown — narrow the dates or the site." } : {}),
    jobs: shown.slice(0, input.limit).map((r) => {
      const j = byId.get(r.jobId)!;
      const usual = usualFor(check.patterns, r.siteId, postcodeArea(j.site?.postcode));
      const expectedId = r.verdict.kind === "fill" || r.verdict.kind === "check" ? r.verdict.officerId : null;
      return {
        jobId: r.jobId,
        site: j.site?.name ?? null,
        type: j.typeLabel ?? j.type,
        at: ukIso(r.at),
        officer: r.assignedId ? check.name(r.assignedId) : null,
        verdict:
          r.onCompanyAccount && r.verdict.kind === "fill"
            ? "on the company account, no person yet"
            : r.onCompanyAccount && r.verdict.kind === "unknown"
              ? "on the company account, and nothing to go on"
              : VERDICT_WORD[r.verdict.kind],
        ...(expectedId ? { expected: check.name(expectedId), expectedOfficerId: expectedId, why: r.why } : {}),
        onRotaThen: r.onShift.map(check.name),
        usually: usual.shares.slice(0, 3).map((s) => ({ officer: check.name(s.officerId), share: Math.round(s.share * 100) })),
        ...(usual.basis ? { usuallyFrom: usual.basis === "site" ? "this site's jobs" : "jobs in its postcode area" } : {}),
      };
    }),
  };
}

/** The activity an id or partner reference points to. */
async function findActivity(input: { id?: string; reference?: string }): Promise<{ kind: ActivityKind; id: string }> {
  const id = input.id?.trim();
  const ref = input.reference?.trim();
  if (id) {
    if (!isUuid(id)) throw new ToolInputError(`"${id}" isn't an id; for LINK-/J… numbers use "reference".`);
    if (await prisma.job.findUnique({ where: { id }, select: { id: true } })) return { kind: "job", id };
    if (await prisma.patrolVisit.findUnique({ where: { id }, select: { id: true } })) return { kind: "visit", id };
    if (await prisma.shift.findUnique({ where: { id }, select: { id: true } })) return { kind: "shift", id };
    throw new ToolInputError("There's no job, patrol visit or shift with that id.");
  }
  if (ref) {
    const job = await prisma.job.findFirst({
      where: { OR: [{ partnerActivityRef: ref }, { partnerReportRef: ref }] },
      select: { id: true },
    });
    if (job) return { kind: "job", id: job.id };
    const visit = await prisma.patrolVisit.findFirst({ where: { partnerActivityRef: ref }, select: { id: true } });
    if (visit) return { kind: "visit", id: visit.id };
    throw new ToolInputError(`No job or patrol visit has the reference "${ref}".`);
  }
  throw new ToolInputError("Give the activity's id (list_activities / review_callout_officers) or a partner reference.");
}

type Named = { id: string; name: string };

const nameWords = (s: string) => s.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);

/**
 * The one officer a typed name points to: the whole name; else one whose name
 * has every typed word (so "Sam" is Sam Example, not Ria Sample); else every
 * typed word starting one of its words; else part of the name. The first of
 * these that fits anyone decides — and it must fit only one.
 */
export function officerByName(text: string, officers: Named[]): Named {
  const low = text.trim().toLowerCase();
  const want = nameWords(low);
  const tiers: ((o: Named) => boolean)[] = [
    (o) => o.name.trim().toLowerCase() === low,
    (o) => want.length > 0 && want.every((w) => nameWords(o.name).includes(w)),
    (o) => want.length > 0 && want.every((w) => nameWords(o.name).some((x) => x.startsWith(w))),
    (o) => low.length > 0 && o.name.toLowerCase().includes(low),
  ];
  for (const fits of tiers) {
    const hits = officers.filter(fits);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new ToolInputError(`"${text.trim()}" fits several officers (${hits.map((o) => o.name).join(", ")}) — say which.`);
    }
  }
  throw new ToolInputError(
    `No active officer is called "${text.trim()}". Officers: ${officers.map((o) => o.name).join(", ")}.`,
  );
}

/** One of our active officers, by id or by name (officerByName); null for "none". */
export async function findOfficer(text: string): Promise<Named | null> {
  const t = text.trim();
  if (/^(none|nobody|no one|no-one)$/i.test(t)) return null;
  const officers = await prisma.user.findMany({
    where: { role: "OFFICER", active: true },
    select: { id: true, name: true },
  });
  if (isUuid(t)) {
    const o = officers.find((x) => x.id === t);
    if (!o) throw new ToolInputError("That id isn't one of our active officers.");
    return o;
  }
  return officerByName(t, officers);
}

export async function setActivityOfficerTool(
  ctx: ToolContext,
  input: { id?: string; reference?: string; officer: string; reason: string },
) {
  const reason = input.reason.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!reason) throw new ToolInputError("Say briefly why — it goes in the history.");
  const activity = await findActivity(input);
  const officer = await findOfficer(input.officer);
  const res = await setActivityOfficer({
    kind: activity.kind,
    id: activity.id,
    officerId: officer?.id ?? null,
    byUserId: ctx.principal.userId,
    source: "claude",
    reason: `${reason} (via Claude)`,
  });
  if (!res.ok) return { changed: false, message: res.error };
  return {
    changed: res.changed,
    kind: res.kind,
    id: res.id,
    site: res.siteName,
    from: res.from?.name ?? null,
    to: res.to?.name ?? null,
    ...(res.changed
      ? {
          pay: res.payRecalculated
            ? res.to
              ? `${res.to.name}'s pay for it was worked out from their rates.`
              : "The officer pay for it was cleared."
            : "Not done yet, so no pay was worked out.",
        }
      : { message: "It was already like that." }),
  };
}
