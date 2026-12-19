/**
 * Which scheduled activity a report from the officer's form (/submit) is
 * for, when it arrives without one — so the activity and its report become
 * one, instead of a report on its own beside the patrol visit, job or shift
 * it was for (owner's request, Dec 2026). The same rules the FastField robot
 * matched reports by (lib/fastfield.ts), in this order:
 *   1. a patrol round filed during a static / dog-handler shift at the site
 *      (from 30 min before it starts to 30 min after it ends) goes on that
 *      shift — a shift takes any number of rounds, and nothing is billed;
 *   2. the nearest job or patrol visit at the site within 3 hours either
 *      side, preferring the form's own kind of work: it's marked done,
 *      billed and paid like a report sent from the job. When that nearest
 *      work already has a report, the new one is most likely a second report
 *      for it: of the same kind (patrol / VPI, callout, lock-up, unlock) it
 *      joins it and changes nothing on it; of another kind it doesn't go on
 *      anything near (never on the next visit along, early) — so:
 *   3. a shift on at the time: the shift (the guard on duty dealt with it);
 *   4. nothing at all within 3 hours: the nearest of the same kind of work
 *      within 18 hours that was already due — a report sent late, or work
 *      logged at the wrong time — never work still to come;
 *   5. else it stays a report on its own.
 *
 * Pure: the activities near the report are loaded by submissionLinkFind.ts.
 */
import {
  familyOf,
  pickActivity,
  pickActivityWide,
  pickShift,
  shiftsOn,
  type ActivityCandidate,
  type ReportSpan,
  type ShiftCandidate,
} from "@/lib/fastfield";
import { formatDateTime, formatTime, ukDayString } from "@/lib/dates";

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

export function planSubmissionLink(input: {
  /** The report's own time: arrival to departure as typed on the form. */
  span: ReportSpan;
  /** The report's time for matching: its arrival, else its departure. */
  when: Date;
  /** The form's kind of work (SubmissionForm). */
  formType: string;
  /** The signed-in officer who sent it, if any. */
  officerId: string | null;
  /** Shifts at the site that could be on at the time. */
  shifts: ShiftCandidate[];
  /** Jobs and visits at the site within 3 hours of `when`. */
  near: ActivityCandidate[];
  /** Jobs and visits at the site within 18 hours of `when`. */
  far: ActivityCandidate[];
  now: Date;
}): SubmissionLink | null {
  const { span, when, formType, officerId, now } = input;
  const shiftsNow = shiftsOn(span, input.shifts);
  const toShift = (why: string): SubmissionLink | null => {
    const ps = pickShift(span, shiftsNow, officerId);
    if (!ps.pick) return null;
    const label = shiftLabel(ps.pick);
    return { kind: "shift", id: ps.pick.id, label, note: `${why} (${label}).` };
  };
  const toActivity = (c: ActivityCandidate, join: boolean, why: string): SubmissionLink => ({
    kind: c.kind,
    id: c.id,
    type: c.type,
    join,
    label: activityLabel(c, when),
    note: why,
  });

  // 1. A patrol round during a static shift belongs to the shift.
  if (formType === "PATROL" && shiftsNow.length) {
    const s = toShift("Patrol round filed during the static shift");
    if (s) return s;
  }

  // 2. The nearest work within 3 hours, preferring the form's own kind.
  const ap = pickActivity(when, formType, input.near);
  if (ap.pick) {
    return toActivity(
      ap.pick,
      false,
      `Added to ${activityLabel(ap.pick, when)} (${apart(ap.minutesApart)} apart) — the scheduled work nearest the report.`,
    );
  }
  // The nearest already has a report: a second report for it. Of the same
  // kind of work it joins it; of another kind it goes on nothing near.
  if (ap.reason === "taken") {
    const family = familyOf(formType);
    if (family != null && familyOf(ap.taken.type) === family) {
      return toActivity(
        ap.taken,
        true,
        `Joined ${activityLabel(ap.taken, when)} (${apart(ap.minutesApart)} apart), which already had a report — left as it was.`,
      );
    }
  }

  // 3. A shift on, and no job or visit to put it on: the shift.
  if (shiftsNow.length) {
    const s = toShift("Filed during the static shift, with no other scheduled work to put it on");
    if (s) return s;
  }

  // 4. Nothing at all within 3 hours: the same kind of work within 18
  //    hours, already due.
  if (ap.reason === "none") {
    const wide = pickActivityWide(when, formType, input.far.filter((c) => !c.taken), now);
    if (wide.pick) {
      return toActivity(
        wide.pick,
        false,
        `Added to ${activityLabel(wide.pick, when)} (${apart(wide.minutesApart)} apart) — nothing was within 3 hours, so the nearest of the same kind within 18 hours.`,
      );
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
