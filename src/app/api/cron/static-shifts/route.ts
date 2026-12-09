import { NextResponse } from "next/server";
import { isAuthorisedCron } from "@/lib/cronAuth";
import { prisma } from "@/lib/db";
import { isNineUk, runStaticShiftCheck } from "@/lib/staticShiftCheck";

/**
 * The 9am static-shift check. vercel.json fires it at 08:00 and 09:00 UTC; it
 * runs on the one that is 9am in London, summer or winter. Adds the static
 * shifts the guards' FastField rounds show were worked but nobody recorded,
 * marked "Auto-added — check it" (lib/staticShiftCheck.ts). Switch it off on
 * Admin → Daily check. `?force=1` runs it at any hour (still CRON_SECRET-gated).
 * Logs counts and error codes only — never sites or names.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!isAuthorisedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  const now = new Date();
  const force = new URL(req.url).searchParams.get("force") === "1";
  if (!force && !isNineUk(now)) {
    return NextResponse.json({ ok: true, ran: false, reason: "not 9am in London" });
  }
  const settings = await prisma.dailyCheckSettings.findUnique({ where: { id: 1 }, select: { staticShiftsOn: true } });
  if (settings && !settings.staticShiftsOn) {
    return NextResponse.json({ ok: true, ran: false, reason: "switched off" });
  }
  try {
    const run = await runStaticShiftCheck({ trigger: "cron", now });
    return NextResponse.json({ ok: true, ran: true, added: run.added.length, notAdded: run.notAdded.length });
  } catch (e: any) {
    console.error("Static-shift check failed:", e?.code ?? e?.name ?? "error");
    return NextResponse.json({ ok: false, error: "Static-shift check failed" }, { status: 500 });
  }
}
