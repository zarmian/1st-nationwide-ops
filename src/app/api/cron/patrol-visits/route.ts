import { NextResponse } from "next/server";
import { isAuthorisedCron } from "@/lib/cronAuth";
import { materializePatrolVisits } from "@/lib/scheduleSync";
import { dedupePatrolVisits } from "@/lib/patrolDedup";
import { prisma } from "@/lib/db";
import { mergeNexusDuplicates } from "@/lib/nexusVisits";
import { snapshotVisitFinanceIfNeeded } from "@/lib/billing";
import { runSiteMerges } from "@/lib/siteMerge";
import { billUnbilledDoneWork } from "@/lib/billingCatchUp";

// Materialising + both clean-ups; the first Nexus merge after a deploy can
// have a month of stubs to fold in.
export const maxDuration = 120;

/**
 * Daily Vercel-cron entry point. Delegates to lib/scheduleSync.
 *
 * Default: today + tomorrow in UK terms. With ?date=YYYY-MM-DD it does
 * just that one day for back-fills.
 *
 * After materialising, auto-cleans any duplicate patrols (same site, exact
 * time and kind) so no manual step is needed — keeps one per slot, cancelling
 * only not-yet-started extras. Then merges any duplicate site records the
 * office asked for (lib/siteMerge), and the Nexus patrol stubs into the visit
 * on our schedule they duplicate (lib/nexusVisits). Last, finished work from
 * the last 35 days that still has no bill gets one where there's now a rate
 * (lib/billingCatchUp — the bill only, never officer pay).
 */
export async function GET(req: Request) {
  if (!isAuthorisedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const url = new URL(req.url);
  const dateParam = url.searchParams.get("date");
  const anchor = dateParam ? new Date(dateParam) : new Date();
  if (isNaN(anchor.getTime())) {
    return NextResponse.json({ error: "Bad date" }, { status: 400 });
  }

  const days = await materializePatrolVisits({
    anchor,
    offsets: dateParam ? [0] : [0, 1],
  });

  // System-run cleanup (no user) of any duplicate visits.
  const dedupe = await dedupePatrolVisits().catch((e) => {
    console.error("auto dedupePatrolVisits failed", e);
    return { groups: 0, cancelled: 0 };
  });

  const sites = await runSiteMerges(prisma);

  const nexus = await mergeNexusDuplicates(prisma, {
    snapshotVisit: snapshotVisitFinanceIfNeeded,
  }).catch((e) => {
    console.error("auto mergeNexusDuplicates failed", e?.code ?? e?.name ?? "error");
    return { checked: 0, merged: 0, keptForReview: 0, failed: 0 };
  });

  const billing = await billUnbilledDoneWork().catch((e) => {
    console.error("billing catch-up failed", e?.code ?? e?.name ?? "error");
    return { checked: 0, jobsBilled: 0, visitsBilled: 0, failed: 0 };
  });

  return NextResponse.json({ ok: true, days, dedupe, sites, nexus, billing });
}
