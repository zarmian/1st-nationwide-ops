import { NextResponse } from "next/server";
import { isAuthorisedCron } from "@/lib/cronAuth";
import { KICK_TARGETS, kickIfOverdue } from "@/lib/syncKick";

export const dynamic = "force-dynamic";

/**
 * Hourly backup timer for the partner syncs (lib/syncKick.ts): starts a sync
 * workflow GitHub has skipped. Needs GITHUB_SYNC_TOKEN; without it, does
 * nothing. Logs say what happened by workflow name and status code only.
 */
export async function GET(req: Request) {
  if (!isAuthorisedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  const token = process.env.GITHUB_SYNC_TOKEN?.trim();
  if (!token) return NextResponse.json({ ok: true, configured: false });

  const now = new Date();
  const results = [];
  for (const target of KICK_TARGETS) {
    const r = await kickIfOverdue(target, token, now);
    if (r.kicked) console.log(`sync timer started ${r.workflow} (${r.why})`);
    else if (r.status) console.error(`sync timer: ${r.workflow} — ${r.why} (${r.status})`);
    results.push(r);
  }
  return NextResponse.json({ ok: true, configured: true, results });
}
