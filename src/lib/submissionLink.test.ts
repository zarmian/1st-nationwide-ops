import { describe, expect, it } from "vitest";
import type { ActivityCandidate, ShiftCandidate } from "@/lib/fastfield";
import { planSubmissionLink, submissionSpan } from "./submissionLink";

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

function plan(opts: {
  form?: string;
  arrived?: string;
  departed?: string;
  shifts?: ShiftCandidate[];
  near?: ActivityCandidate[];
  far?: ActivityCandidate[];
  now?: Date;
}) {
  const { span, when } = submissionSpan(
    opts.arrived ? T(opts.arrived) : null,
    opts.departed ? T(opts.departed) : null,
    opts.now ?? T("23:59"),
  );
  return planSubmissionLink({
    span,
    when,
    formType: opts.form ?? "PATROL",
    officerId: null,
    shifts: opts.shifts ?? [],
    near: opts.near ?? [],
    far: opts.far ?? opts.near ?? [],
    now: opts.now ?? T("23:59"),
  });
}

describe("planSubmissionLink", () => {
  it("puts a patrol round filed during a static shift on the shift", () => {
    const link = plan({
      arrived: "23:10",
      departed: "23:25",
      shifts: [shift("s1", "19:00", "07:00")],
      near: [visit("v1", "23:00")],
    });
    expect(link).toMatchObject({ kind: "shift", id: "s1", label: "the shift 19:00–07:00" });
  });

  it("adds a report to the nearest scheduled visit within 3 hours", () => {
    const link = plan({ arrived: "22:20", near: [visit("v1", "22:00"), visit("v2", "02:00")] });
    expect(link).toMatchObject({ kind: "visit", id: "v1", join: false, label: "the patrol visit at 22:00" });
    expect(link?.note).toContain("20 min apart");
  });

  it("prefers the form's own kind of work", () => {
    const link = plan({ form: "LOCK", arrived: "21:05", near: [visit("v1", "21:00"), job("j1", "LOCK", "21:30")] });
    expect(link).toMatchObject({ kind: "job", id: "j1", type: "LOCK", label: "the lock-up at 21:30" });
  });

  it("names work by its scheduled time, not when it was done", () => {
    const done = visit("v1", "22:00", { times: [T("22:00"), T("22:40"), T("22:55")], taken: true });
    expect(plan({ arrived: "22:50", near: [done] })).toMatchObject({ join: true, label: "the patrol visit at 22:00" });
  });

  it("joins the nearest work when it already has a report — never the next visit along, early", () => {
    const link = plan({ arrived: "22:10", near: [visit("v1", "22:00", { taken: true }), visit("v2", "23:00")] });
    expect(link).toMatchObject({ kind: "visit", id: "v1", join: true });
    expect(link?.note).toContain("already had a report");
  });

  it("takes free work when it's the nearer", () => {
    const link = plan({ arrived: "22:45", near: [visit("v1", "22:00", { taken: true }), visit("v2", "23:00")] });
    expect(link).toMatchObject({ id: "v2", join: false });
  });

  it("never joins reported work of another kind, nor reaches past it", () => {
    expect(plan({ arrived: "22:10", near: [job("j1", "LOCK", "21:00", { taken: true })] })).toBeNull();
    // With a shift on, the shift takes it.
    const onShift = plan({
      form: "ALARM_RESPONSE",
      arrived: "22:10",
      shifts: [shift("s1", "19:00", "07:00")],
      near: [job("j1", "LOCK", "21:00", { taken: true })],
    });
    expect(onShift).toMatchObject({ kind: "shift", id: "s1" });
  });

  it("puts other work during a shift on the shift when nothing is scheduled near", () => {
    const link = plan({ form: "ALARM_RESPONSE", arrived: "02:00", shifts: [shift("s1", "19:00", "07:00")] });
    // 02:00 on the 18th is before the shift (19:00 on the 18th): not on it.
    expect(link).toBeNull();
    const onShift = planSubmissionLink({
      span: { from: T("02:00", 19), to: T("02:20", 19) },
      when: T("02:00", 19),
      formType: "ALARM_RESPONSE",
      officerId: null,
      shifts: [shift("s1", "19:00", "07:00")],
      near: [],
      far: [],
      now: T("03:00", 19),
    });
    expect(onShift).toMatchObject({ kind: "shift", id: "s1" });
  });

  it("looks up to 18 hours away for the same kind of work already due", () => {
    const far = [visit("v1", "14:00"), job("j1", "LOCK", "15:00")];
    const link = plan({ arrived: "21:30", near: [], far, now: T("21:45") });
    expect(link).toMatchObject({ kind: "visit", id: "v1", join: false });
    expect(link?.note).toContain("nothing was within 3 hours");
  });

  it("never completes work still to come from that far", () => {
    const later = [visit("v1", "05:00", { times: [T("05:00", 19)] })];
    expect(plan({ arrived: "20:00", near: [], far: later, now: T("20:10") })).toBeNull();
  });

  it("leaves a report on its own when nothing fits", () => {
    expect(plan({ arrived: "12:00" })).toBeNull();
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
