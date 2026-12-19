import { NextResponse } from "next/server";
import { isAuthorisedCron } from "@/lib/cronAuth";
import { attachWaitingReports } from "@/lib/submissionRelink";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every 15 minutes: reports from the officer's form still on their own (the
 * last two weeks) are matched to the scheduled work they're for, by the same
 * rules as when a report is sent (lib/submissionLink.ts) — reports sent before
 * that matching existed, or before their job was added. Database only.
 *
 * Bypassable in dev when CRON_SECRET isn't set.
 */
export async function GET(req: Request) {
  if (!isAuthorisedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  try {
    const summary = await attachWaitingReports();
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    // An error's code or name only — never its message.
    const code = (e as { code?: string })?.code ?? (e as Error)?.name ?? "error";
    console.error("link-reports failed:", code);
    return NextResponse.json({ ok: false, error: code }, { status: 500 });
  }
}
