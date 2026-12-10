/**
 * review_static_shifts (read, for the Claude connector) — the check before
 * add_static_shift, and a look at what the 9am static-shift check does. The
 * finding is shared with the 9am check (lib/staticShiftCheck.ts): nights whose
 * FastField rounds are waiting with no shift covering them, the shift to add
 * for each, and whether the 9am check adds it (or why not). For context, each
 * site's usual pattern (lib/staticShiftPattern.ts) and the nights it expects
 * that have no shift and no rounds — probably not guarded. No money.
 */
import { prisma } from "@/lib/db";
import { CHECK_WINDOW_DAYS, ON_SITE_M, TIMES_FROM_TEXT, findMissingStaticShifts } from "@/lib/staticShiftCheck";
import { describePattern, expectedShifts, learnPattern, missingShifts } from "@/lib/staticShiftPattern";
import { matchSites, resolveDayRange, siteLabel, ukDayOffset, ukIso, ukToday, type ToolContext } from "./common";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export async function reviewStaticShiftsTool(ctx: ToolContext, input: { from?: string; to?: string; site?: string }) {
  const range = resolveDayRange(input, { from: ukDayOffset(ctx.now, -6), to: ukToday(ctx.now) }, 31);
  const siteFilter = input.site ? await matchSites(input.site) : null;
  // A night's rounds run into the next morning.
  const until = new Date(Math.min(range.toDate.getTime() + 12 * HOUR_MS, ctx.now.getTime()));
  const sites = await findMissingStaticShifts({
    from: range.fromDate,
    until,
    now: ctx.now,
    ...(siteFilter ? { siteIds: siteFilter.ids } : {}),
  });

  const days: string[] = [];
  for (let t = Date.parse(`${range.from}T00:00:00Z`); t <= Date.parse(`${range.to}T00:00:00Z`); t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  const checkFrom = ukDayOffset(ctx.now, -CHECK_WINDOW_DAYS);

  const out = sites
    .filter((s) => siteFilter || s.nights.length)
    .map((s) => {
      const pattern = learnPattern(s.recorded, ctx.now);
      const spans = s.inWindow.map((x) => ({ start: x.start, end: x.end }));
      const quiet = missingShifts(
        expectedShifts(pattern, days).filter((e) => e.end <= ctx.now),
        spans,
      )
        .map((e) => e.day)
        .filter((day) => !s.nights.some((n) => n.night === day));
      return {
        site: siteLabel({ name: s.siteName, code: s.siteCode }),
        siteId: s.siteId,
        usualPattern: describePattern(pattern),
        shiftsInWindow: s.inWindow.length,
        autoAddedInWindow: s.inWindow.filter((x) => x.autoAddedBy).length,
        missing: s.nights.map((n) => ({
          night: n.night,
          addFrom: ukIso(n.start),
          addTo: ukIso(n.end),
          timesFrom: TIMES_FROM_TEXT[n.timesFrom],
          waitingRounds: n.rounds,
          firstRound: ukIso(n.firstRound),
          lastRound: ukIso(n.lastRound),
          guardNamesOnRounds: n.guardNames,
          officer: n.officerName,
          the9amCheck: n.notAdded
            ? `won't add it: ${n.notAdded}`
            : n.night >= checkFrom
              ? "will add it at 9am"
              : `won't add it: it only looks at the last ${CHECK_WINDOW_DAYS} days`,
        })),
        ...(quiet.length ? { usualNightsWithNoShiftAndNoRounds: quiet } : {}),
      };
    })
    .sort((a, b) => b.missing.length - a.missing.length || a.site.localeCompare(b.site));

  const settings = await prisma.dailyCheckSettings.findUnique({
    where: { id: 1 },
    select: { staticShiftsOn: true, staticShiftsRanAt: true },
  });
  return {
    window: { from: range.from, to: range.to },
    ...(siteFilter ? { sitesMatched: siteFilter.names } : {}),
    the9amCheck: {
      on: settings?.staticShiftsOn ?? true,
      lastRan: ukIso(settings?.staticShiftsRanAt ?? null),
    },
    howItWorks: `The office records each guarded night after it, as one completed shift per site at the site's usual times for that weekday, mostly on the company's own officer account (1st Nationwide Security). The owner's rule: a round on the Site Patrol Form at a site — placed there by its site name and map location (GPS within ${ON_SITE_M} m of the site, or its geofence) — means a static guard was on site, and the night needs a shift, however many rounds came in, whoever filed them and whether or not the site has had shifts before. A shift is missing when such rounds are waiting with no shift within 30 minutes of their typed time; rounds 5+ hours apart are different nights. For each such night: the shift to add — the site's usual times for that day, else the client's usual times at its other sites, else the site's usual times on any day, stretched to cover the rounds; with none, from the first round to the last with 30 minutes either side — the guard names typed on the rounds (free text, often not app users), and the officer the site's shifts are usually on. Every day at 9am the app adds, by itself, each such night of the last ${CHECK_WINDOW_DAYS} days that's over, 24 hours or less and overlapping no shift — marked "Auto-added — check it"; the9amCheck says which, and why not for the rest. Add those with add_static_shift only when the user asks. usualNightsWithNoShiftAndNoRounds: nights the pattern expects with no shift and no rounds — probably not guarded; don't add those unless the user knows they were. Only sites with something missing are listed unless you name a site.`,
    sites: out,
  };
}
