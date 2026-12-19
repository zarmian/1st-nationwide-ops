/**
 * Which scheduled activity a report from the officer's form (/submit) is
 * for, when it arrives without one — so the activity and its report become
 * one, instead of a report on its own beside the patrol visit, job or shift
 * it was for (owner's request, Dec 2026). By place and time only, never by
 * the kind of work: a lock-up or unlock is often sent as a "patrol" (owner,
 * Dec 2026), so the form's type is never relied on. In this order:
 *   1. the nearest job or patrol visit at the site, within 3 hours either
 *      side (nearest time; then the earlier; then by id), of any kind:
 *      - with no report yet: it takes the report — marked done, billed and
 *        paid like a report sent from the job;
 *      - already reported: the new report joins it, changing nothing on it,
 *        only within 30 minutes (a second report for the same work) — a
 *        report further off is other work, and isn't hidden in it;
 *   2. during a static / dog-handler shift at the site (from 30 min before
 *      it starts to 30 min after it ends), a job or visit takes the report
 *      only within 30 minutes; otherwise the shift does — a guard's rounds
 *      every hour or two mustn't pile onto the lock-up an hour away; a shift
 *      takes any number of rounds, and nothing is billed;
 *   3. else the report stays on its own.
 * Never work further than 3 hours away: without the kind of work to go by,
 * that could complete the wrong job (an evening report, that morning's
 * unlock).
 *
 * Pure: the activities near the report are loaded by submissionLinkFind.ts.
 */
import {
  MATCH_WINDOW_MIN,
  pickShift,
  shiftsOn,
  type ActivityCandidate,
  type ReportSpan,
  type ShiftCandidate,
} from "@/lib/fastfield";
import { formatDateTime, formatTime, ukDayString } from "@/lib/dates";

/** Reported work this close takes a second report; further off it's other work. */
export const JOIN_WITHIN_MIN = 30;
/** During a shift, a job or visit this close takes the report; else the shift. */
export const ON_SHIFT_WITHIN_MIN = 30;

export type SubmissionLink =
  | { kind: "shift"; id: string; label: string; note: string }
  | {
      kind: "job" | "visit";
      id: string;
      /** JobType, or PATROL / VPI for a patrol visit. */
      type: string;
      /** The activity already has a report: this one joins it, and the
       *  activity is left as it is (already done, billed and paid). */
      join: boolean;
      label: string;
      note: string;
    };

const NOUN: Record<string, string> = {
  ALARM_RESPONSE: "alarm response",
  PATROL: "patrol",
  LOCK: "lock-up",
  UNLOCK: "unlock",
  KEY_COLLECTION: "key collection",
  KEY_DROPOFF: "key drop-off",
  SURVEY: "survey",
  VPI: "VPI",
  ADHOC: "callout",
};

/** "the patrol visit at 22:00" / "the lock-up at 18 Dec, 21:00" — at its
 *  scheduled time (an activity's first time; submissionLinkFind.ts lists the
 *  scheduled one first), else the nearest it records. */
function activityLabel(c: ActivityCandidate, when: Date): string {
  const noun = c.kind === "visit" ? `${NOUN[c.type] ?? "patrol"} visit` : NOUN[c.type] ?? "job";
  const at = c.times[0] ?? nearestTime(c, when);
  const time = ukDayString(at) === ukDayString(when) ? formatTime(at) : formatDateTime(at);
  return `the ${noun} at ${time}`;
}

function shiftLabel(s: ShiftCandidate): string {
  const start = s.scheduled?.start ?? s.start;
  const end = s.scheduled?.end ?? s.end;
  return `the shift ${formatTime(start)}–${formatTime(end)}`;
}

function nearestTime(c: ActivityCandidate, when: Date): Date {
  return c.times.reduce((best, t) =>
    Math.abs(t.getTime() - when.getTime()) < Math.abs(best.getTime() - when.getTime()) ? t : best,
  );
}

const apart = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** Minutes between the report and an activity: its time nearest the report's. */
function minutesApart(c: ActivityCandidate, when: Date): number {
  return Math.min(...c.times.map((t) => Math.abs(t.getTime() - when.getTime()) / 60000));
}

/** The job or visit nearest the report in time, within `windowMin`: then the
 *  earlier, then by id. Any kind of work. */
export function nearestActivity(
  when: Date,
  candidates: ActivityCandidate[],
  windowMin: number = MATCH_WINDOW_MIN,
): { activity: ActivityCandidate; minutes: number } | null {
  const near = candidates
    .filter((c) => c.times.length > 0)
    .map((c) => ({ activity: c, minutes: minutesApart(c, when) }))
    .filter((x) => x.minutes <= windowMin)
    .sort(
      (a, b) =>
        a.minutes - b.minutes ||
        Math.min(...a.activity.times.map((t) => t.getTime())) - Math.min(...b.activity.times.map((t) => t.getTime())) ||
        a.activity.id.localeCompare(b.activity.id),
    );
  return near[0] ?? null;
}

export function planSubmissionLink(input: {
  /** The report's own time: arrival to departure as typed on the form. */
  span: ReportSpan;
  /** The report's time for matching: its arrival, else its departure. */
  when: Date;
  /** The signed-in officer who sent it, if any (to choose between shifts). */
  officerId: string | null;
  /** Shifts at the site that could be on at the time. */
  shifts: ShiftCandidate[];
  /** Jobs and visits at the site within 3 hours of `when`. */
  near: ActivityCandidate[];
}): SubmissionLink | null {
  const { span, when, officerId } = input;
  const shiftsNow = shiftsOn(span, input.shifts);
  const onShift = shiftsNow.length > 0;
  const nearest = nearestActivity(when, input.near);

  if (nearest) {
    const { activity: c } = nearest;
    const m = Math.round(nearest.minutes);
    const label = activityLabel(c, when);
    const reach = onShift ? ON_SHIFT_WITHIN_MIN : MATCH_WINDOW_MIN;
    if (!c.taken && nearest.minutes <= reach) {
      return {
        kind: c.kind,
        id: c.id,
        type: c.type,
        join: false,
        label,
        note: `Added to ${label} (${apart(m)} apart) — the scheduled work nearest the report.`,
      };
    }
    if (c.taken && nearest.minutes <= JOIN_WITHIN_MIN) {
      return {
        kind: c.kind,
        id: c.id,
        type: c.type,
        join: true,
        label,
        note: `Joined ${label} (${apart(m)} apart), which already had a report — left as it was.`,
      };
    }
  }

  if (onShift) {
    const ps = pickShift(span, shiftsNow, officerId);
    if (ps.pick) {
      const label = shiftLabel(ps.pick);
      const why = nearest
        ? `Filed during the static shift (${label}); no other scheduled work was within ${ON_SHIFT_WITHIN_MIN} minutes.`
        : `Filed during the static shift (${label}).`;
      return { kind: "shift", id: ps.pick.id, label, note: why };
    }
  }
  return null;
}

/** The report's time from the form: arrival to departure, either standing
 *  in for the other, else when it was sent. */
export function submissionSpan(
  arrivedAt: Date | null,
  departedAt: Date | null,
  sentAt: Date,
): { span: ReportSpan; when: Date } {
  const from = arrivedAt ?? departedAt ?? sentAt;
  const to = departedAt ?? from;
  return { span: { from, to: to.getTime() < from.getTime() ? from : to }, when: from };
}
