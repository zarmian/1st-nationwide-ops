import Link from "next/link";
import { prisma } from "@/lib/db";
import { formatDateTime, formatTime } from "@/lib/dates";
import { autoAddedByText } from "@/lib/autoAddedBy";
import { CHECK_WINDOW_DAYS, type StaticShiftRun } from "@/lib/staticShiftCheck";
import { StaticShiftControls } from "./StaticShiftControls";

const SHOW = 50;

/** Admin → Daily check: the 9am static-shift check — its switch, its last
 *  run, the auto-added shifts nobody has checked, and the nights it left. */
export async function StaticShiftsCard() {
  const toCheckWhere = { autoAddedBy: { not: null }, autoAddedCheckedAt: null };
  const [settings, toCheck, toCheckCount] = await Promise.all([
    prisma.dailyCheckSettings.findUnique({
      where: { id: 1 },
      select: { staticShiftsOn: true, staticShiftsResult: true },
    }),
    prisma.shift.findMany({
      where: toCheckWhere,
      orderBy: { scheduledStartsAt: "desc" },
      take: SHOW,
      select: {
        id: true,
        scheduledStartsAt: true,
        scheduledEndsAt: true,
        autoAddedBy: true,
        site: { select: { name: true } },
        officer: { select: { name: true } },
      },
    }),
    prisma.shift.count({ where: toCheckWhere }),
  ]);
  const run = (settings?.staticShiftsResult ?? null) as unknown as StaticShiftRun | null;

  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 space-y-1">
        <h2 className="font-semibold text-brand-navy">Static shifts — the 9am check</h2>
        <p className="text-xs text-slate-500">
          Every day at 9am the app looks at the last {CHECK_WINDOW_DAYS} days of FastField rounds. A Site Patrol Form
          round at a site — placed there by its site name and map location — means a static guard was on site, so a
          night with rounds but no shift recorded gets its shift, however many rounds came in and whoever filed them:
          at the site&rsquo;s usual times for that day, on the officer its shifts are usually on, and billed like
          &ldquo;Record a completed shift&rdquo;. It&rsquo;s marked &ldquo;Auto-added — check it&rdquo; until someone
          presses &ldquo;Looks right&rdquo; on it. Nights it can&rsquo;t add yet (not over, longer than 24 hours, or in
          the way of a shift already there) are listed below. If you record the same shift by hand, your entry
          replaces the auto-added one, so nothing is billed twice.
        </p>
      </div>
      <div className="px-4 py-3 border-b border-slate-100 space-y-2">
        <StaticShiftControls on={settings?.staticShiftsOn ?? true} />
        <p className="text-xs text-slate-500">
          {run
            ? `Last run ${formatDateTime(run.ranAt)} (${run.trigger === "cron" ? "the 9am run" : "run by hand"}): added ${run.added.length}, ${run.notAdded.length} left for you.`
            : "Not run yet — the first run is at 9am."}
        </p>
      </div>

      <div className="px-4 py-2 bg-slate-50 border-b border-slate-100">
        <h3 className="text-sm font-medium text-slate-800">Auto-added shifts to check ({toCheckCount})</h3>
      </div>
      {toCheck.length === 0 ? (
        <div className="px-4 py-3 text-sm text-slate-500">None — every auto-added shift has been checked.</div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {toCheck.map((s) => (
            <li key={s.id} className="px-4 py-2.5 text-sm flex flex-wrap items-center gap-x-2">
              <span className="font-medium text-slate-900">{s.site.name}</span>
              <span className="text-slate-600">
                {formatDateTime(s.scheduledStartsAt)}–{formatTime(s.scheduledEndsAt)} · {s.officer?.name ?? "no officer"}
              </span>
              <span className="text-xs text-slate-500">added by {autoAddedByText(s.autoAddedBy ?? "")}</span>
              <Link href={`/shifts/${s.id}`} className="ml-auto text-xs text-brand-blue-dark hover:underline">
                Check it →
              </Link>
            </li>
          ))}
          {toCheckCount > toCheck.length && (
            <li className="px-4 py-2 text-xs text-slate-500">
              And {toCheckCount - toCheck.length} more — the newest {SHOW} are shown.
            </li>
          )}
        </ul>
      )}

      {run && run.notAdded.length > 0 && (
        <>
          <div className="px-4 py-2 bg-slate-50 border-y border-slate-100">
            <h3 className="text-sm font-medium text-slate-800">
              Nights with rounds that the check couldn&rsquo;t add ({run.notAdded.length})
            </h3>
            <p className="text-xs text-slate-500">
              From its last run, with the reason. Record the shift by hand, or wait for the next run.
            </p>
          </div>
          <ul className="divide-y divide-slate-100">
            {run.notAdded.map((n, i) => (
              <li key={`${n.siteId}-${n.start}-${i}`} className="px-4 py-2.5 text-sm space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium text-slate-900">{n.site}</span>
                  <span className="text-slate-600">
                    {formatDateTime(n.start)}–{formatTime(n.end)} · {n.rounds} round{n.rounds === 1 ? "" : "s"}
                  </span>
                  <Link href={`/sites/${n.siteId}`} className="ml-auto text-xs text-brand-blue-dark hover:underline">
                    Site →
                  </Link>
                </div>
                <p className="text-xs text-slate-600">{n.why}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
