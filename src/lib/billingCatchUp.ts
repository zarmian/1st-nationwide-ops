/**
 * Nightly billing catch-up (cron patrol-visits): finished work that still has
 * no bill gets one, once there's a rate for it. It catches:
 *   - a Nexus or Keyholding job whose site had no rate for the service when
 *     its robot recorded it, and gets one later (the daily Nexus site sync,
 *     or a rate typed in on the site's page);
 *   - a partner job whose site was only matched later, or that has no site
 *     (Nexus jobs bill at Nexus's standard rate then — partnerStandardRates);
 *   - work finished anywhere that didn't bill it.
 *
 * Only the bill: officer pay is never touched here, so last week's payroll
 * doesn't change behind anyone's back ("Bill missing" on /finance does both,
 * on purpose). Only what's empty: a bill already on the work is never
 * changed. Skips work that bills elsewhere (shift jobs, jobs tied to a visit)
 * and possible duplicates (the office decides which one counts).
 *
 * The last CATCH_UP_DAYS of finished work, newest first, at most CAP of each
 * kind a night. Never throws: failures are counted, logged by code only.
 */
import { prisma } from "@/lib/db";
import { BILLED_ELSEWHERE_JOB_TYPES, fillJobFinance, fillVisitFinance } from "@/lib/billing";

export const CATCH_UP_DAYS = 35;
const CAP = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CatchUpResult = {
  checked: number;
  jobsBilled: number;
  visitsBilled: number;
  failed: number;
};

const code = (e: unknown) => {
  const c = (e as { code?: unknown })?.code;
  return typeof c === "string" ? c : e instanceof Error ? e.name : "error";
};

export async function billUnbilledDoneWork(now: Date = new Date()): Promise<CatchUpResult> {
  const since = new Date(now.getTime() - CATCH_UP_DAYS * DAY_MS);
  const [jobs, visits] = await Promise.all([
    prisma.job.findMany({
      where: {
        billedAmount: null,
        status: { not: "CANCELLED" },
        possibleDuplicate: false,
        patrolVisitId: null,
        // A partner's job with no site still bills, at its standard rate.
        OR: [{ siteId: { not: null } }, { partnerId: { not: null } }],
        type: { notIn: [...BILLED_ELSEWHERE_JOB_TYPES] },
        completedAt: { gte: since, lte: now },
      },
      select: { id: true },
      orderBy: { completedAt: "desc" },
      take: CAP,
    }),
    prisma.patrolVisit.findMany({
      where: {
        billedAmount: null,
        status: "COMPLETED",
        departedAt: { gte: since, lte: now },
      },
      select: { id: true },
      orderBy: { departedAt: "desc" },
      take: CAP,
    }),
  ]);

  const out: CatchUpResult = { checked: jobs.length + visits.length, jobsBilled: 0, visitsBilled: 0, failed: 0 };
  for (const j of jobs) {
    try {
      if ((await fillJobFinance(j.id, prisma, { pay: false })).billed) out.jobsBilled++;
    } catch (e) {
      out.failed++;
      console.error("billing catch-up (job) failed:", code(e));
    }
  }
  for (const v of visits) {
    try {
      if ((await fillVisitFinance(v.id, prisma, { pay: false })).billed) out.visitsBilled++;
    } catch (e) {
      out.failed++;
      console.error("billing catch-up (visit) failed:", code(e));
    }
  }
  return out;
}
