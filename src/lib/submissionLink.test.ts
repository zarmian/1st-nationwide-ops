import { describe, expect, it } from "vitest";
import type { ActivityCandidate, ShiftCandidate } from "@/lib/fastfield";
import { nearestActivity, planSubmissionLink, submissionSpan } from "./submissionLink";

// 18 Dec 2026 is GMT, so UTC times are UK times.
const T = (hhmm: string, day = 18) => new Date(`2026-12-${day}T${hhmm}:00Z`);

const visit = (id: string, at: string, opts: Partial<ActivityCandidate> = {}): ActivityCandidate => ({
  kind: "visit",
  id,
  type: "PATROL",
  times: [T(at)],
  taken: false,
  ...opts,
});
const job = (id: string, type: string, at: string, opts: Partial<ActivityCandidate> = {}): ActivityCandidate => ({
  kind: "job",
  id,
  type,
  times: [T(at)],
  taken: false,
  ...opts,
});
const shift = (id: string, from: string, to: string, toDay = 19): ShiftCandidate => ({
  id,
  officerId: null,
  start: T(from),
  end: T(to, toDay),
  scheduled: { start: T(from), end: T(to, toDay) },
});

function plan(opts: { arrived: string; departed?: string; shifts?: ShiftCandidate[]; near?: ActivityCandidate[] }) {
  const { span, when } = submissionSpan(T(opts.arrived), opts.departed ? T(opts.departed) : null, T("23:59"));
  return planSubmissionLink({ span, when, officerId: null, shifts: opts.shifts ?? [], near: opts.near ?? [] });
}

describe("planSubmissionLink — by place and time, never the kind of work", () => {
  it("adds a report to the nearest scheduled work within 3 hours", () => {
    const link = plan({ arrived: "22:20", near: [visit("v1", "22:00"), visit("v2", "02:00", { times: [T("02:00", 19)] })] });
    expect(link).toMatchObject({ kind: "visit", id: "v1", join: false, label: "the patrol visit at 22:00" });
    expect(link?.note).toContain("20 min apart");
  });

  it("takes the nearest whatever its kind — a lock-up sent as a patrol finds the lock-up", () => {
    const link = plan({ arrived: "21:05", near: [visit("v1", "22:00"), job("j1", "LOCK", "21:00")] });
    expect(link).toMatchObject({ kind: "job", id: "j1", type: "LOCK", label: "the lock-up at 21:00" });
  });

  it("reaches as far as 3 hours, and no further", () => {
    expect(plan({ arrived: "21:00", near: [job("j1", "UNLOCK", "23:55")] })).toMatchObject({ id: "j1" });
    expect(plan({ arrived: "21:00", near: [job("j1", "UNLOCK", "00:05", { times: [T("00:05", 19)] })] })).toBeNull();
  });

  it("joins reported work within 30 minutes, whatever its kind, and changes nothing", () => {
    const link = plan({ arrived: "21:20", near: [job("j1", "LOCK", "21:00", { taken: true })] });
    expect(link).toMatchObject({ kind: "job", id: "j1", join: true });
    expect(link?.note).toContain("already had a report");
  });

  it("never hides other work in reported work further off — nor puts it on the next visit along", () => {
    expect(plan({ arrived: "22:10", near: [job("j1", "LOCK", "21:00", { taken: true })] })).toBeNull();
    // 22:00 is reported and nearest; 23:00 is free but further: neither.
    expect(plan({ arrived: "22:35", near: [visit("v1", "22:00", { taken: true }), visit("v2", "23:15")] })).toBeNull();
  });

  it("takes free work when it's the nearer", () => {
    const link = plan({ arrived: "22:45", near: [visit("v1", "22:00", { taken: true }), visit("v2", "23:00")] });
    expect(link).toMatchObject({ id: "v2", join: false });
  });

  it("during a shift: work within 30 minutes takes the report, else the shift", () => {
    const night = [shift("s1", "19:00", "07:00")];
    const lockUp = job("j1", "LOCK", "21:00");
    // The guard's round at 21:10 is the lock-up.
    expect(plan({ arrived: "21:10", shifts: night, near: [lockUp] })).toMatchObject({ kind: "job", id: "j1" });
    // The rounds at 20:00 and 22:00 go on the shift, not the lock-up an hour away.
    const early = plan({ arrived: "20:00", shifts: night, near: [lockUp] });
    expect(early).toMatchObject({ kind: "shift", id: "s1", label: "the shift 19:00–07:00" });
    expect(early?.note).toContain("no other scheduled work was within 30 minutes");
    expect(plan({ arrived: "22:00", shifts: night, near: [job("j1", "LOCK", "21:00", { taken: true })] })).toMatchObject({
      kind: "shift",
      id: "s1",
    });
  });

  it("puts a report on the shift when nothing else is scheduled", () => {
    const link = plan({ arrived: "23:10", departed: "23:25", shifts: [shift("s1", "19:00", "07:00")] });
    expect(link).toMatchObject({ kind: "shift", id: "s1" });
    expect(link?.note).toBe("Filed during the static shift (the shift 19:00–07:00).");
  });

  it("doesn't count a shift the report isn't on", () => {
    // 02:00 on the 18th is before the shift starting 19:00 that day.
    expect(plan({ arrived: "02:00", shifts: [shift("s1", "19:00", "07:00")] })).toBeNull();
  });

  it("names work by its scheduled time, not when it was done", () => {
    const done = visit("v1", "22:00", { times: [T("22:00"), T("22:40"), T("22:55")], taken: true });
    expect(plan({ arrived: "22:50", near: [done] })).toMatchObject({ join: true, label: "the patrol visit at 22:00" });
  });

  it("leaves a report on its own when nothing fits", () => {
    expect(plan({ arrived: "12:00" })).toBeNull();
  });
});

describe("nearestActivity", () => {
  it("breaks a tie by the earlier work, then by id", () => {
    const a = job("b", "LOCK", "21:00");
    const b = job("a", "UNLOCK", "22:00");
    expect(nearestActivity(T("21:30"), [b, a])?.activity.id).toBe("b");
    const c = job("z", "LOCK", "21:00");
    const d = job("y", "LOCK", "21:00");
    expect(nearestActivity(T("21:00"), [c, d])?.activity.id).toBe("y");
  });
});

describe("submissionSpan", () => {
  const sent = T("23:00");
  it("runs from arrival to departure", () => {
    expect(submissionSpan(T("22:00"), T("22:30"), sent)).toEqual({ span: { from: T("22:00"), to: T("22:30") }, when: T("22:00") });
  });
  it("uses one time when only one is typed, else when it was sent", () => {
    expect(submissionSpan(null, T("22:30"), sent).when).toEqual(T("22:30"));
    expect(submissionSpan(T("22:00"), null, sent).span).toEqual({ from: T("22:00"), to: T("22:00") });
    expect(submissionSpan(null, null, sent).when).toEqual(sent);
  });
  it("never runs backwards", () => {
    expect(submissionSpan(T("22:30"), T("22:00"), sent).span).toEqual({ from: T("22:30"), to: T("22:30") });
  });
});
